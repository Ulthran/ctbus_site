terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "= 5.100.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "= 2.8.1"
    }
  }
  backend "s3" {
    bucket       = "ctbus-tfstates"
    key          = "wh40k/site.tfstate"
    region       = "us-east-1"
    use_lockfile = true
    encrypt      = true
  }
}

provider "aws" {
  region = "us-east-1"
}

variable "domain" {
  type    = string
  default = "wh40k.charliebushman.com"
}

variable "zone_name" {
  type    = string
  default = "charliebushman.com"
}

variable "bucket_name" {
  type    = string
  default = "ctbus-wh40k-site"
}

variable "auth_origin" {
  type    = string
  default = "https://auth.charliebushman.com"
}

# The wildcard certificate for the site's domain (issued in us-east-1, as CloudFront requires).
data "aws_acm_certificate" "site" {
  domain      = var.zone_name
  statuses    = ["ISSUED"]
  key_types   = ["EC_prime256v1", "RSA_2048"] # the data source only looks for RSA_2048 by default
  most_recent = true
}

data "aws_route53_zone" "selected" {
  name = var.zone_name
}

# Written by the auth stack (ctbus_site/auth); only this app's edge function can verify this app's tokens.
data "aws_ssm_parameter" "gate_secret" {
  name            = "/ctbus-auth/apps/wh40k/secret"
  with_decryption = true
}

resource "aws_s3_bucket" "site" {
  #checkov:skip=CKV_AWS_21:Rebuilt from the local data on every publish; versioning is not needed.
  #checkov:skip=CKV2_AWS_61:The bucket only holds the current build.
  #checkov:skip=CKV_AWS_145:SSE-S3 (AES256) is enough for a private bucket behind CloudFront; the content is not secret.
  bucket = var.bucket_name
}

resource "aws_s3_bucket_public_access_block" "site" {
  bucket                  = aws_s3_bucket.site.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "site" {
  bucket = aws_s3_bucket.site.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_cloudfront_origin_access_control" "site" {
  name                              = var.bucket_name
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_function" "gate" {
  name    = "wh40k-gate"
  runtime = "cloudfront-js-2.0"
  publish = true
  code = replace(replace(replace(file("${path.module}/gate.js"),
    "__APP__", "wh40k"),
    "__AUTH_ORIGIN__", var.auth_origin),
  "__SECRET__", data.aws_ssm_parameter.gate_secret.value)
}

resource "aws_cloudfront_response_headers_policy" "site" {
  #checkov:skip=CKV_AWS_259:Carried over unchanged when the stack moved into this repo; HSTS is a separate change.
  name = "wh40k-security-headers"
  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 31536000
      include_subdomains         = true
      override                   = true
    }
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "same-origin"
      override        = true
    }
  }
  custom_headers_config {
    items {
      header   = "Cache-Control"
      value    = "private, max-age=300"
      override = true
    }
  }
}

resource "aws_cloudfront_distribution" "site" {
  #checkov:skip=CKV_AWS_86:Access logging not needed for a private personal site
  #checkov:skip=CKV_AWS_310:Single origin, no failover needed
  #checkov:skip=CKV2_AWS_32:Headers policy is attached
  #checkov:skip=CKV_AWS_374:No geo restriction needed
  #checkov:skip=CKV2_AWS_47:No WAF for a personal site
  #checkov:skip=CKV_AWS_68:No WAF for a personal site
  enabled             = true
  default_root_object = "index.html"
  aliases             = [var.domain]
  price_class         = "PriceClass_100"

  origin {
    domain_name              = aws_s3_bucket.site.bucket_regional_domain_name
    origin_id                = "s3"
    origin_access_control_id = aws_cloudfront_origin_access_control.site.id
  }

  default_cache_behavior {
    target_origin_id           = "s3"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = "658327ea-f89d-4fab-a63d-7e88639e58f6" # Managed-CachingOptimized
    response_headers_policy_id = aws_cloudfront_response_headers_policy.site.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.gate.arn
    }
  }

  # Editable data: /w/* goes to the write Lambda (see write-api.tf). Not cached; the gate cookie is checked here and again in the Lambda.
  origin {
    domain_name = replace(replace(aws_lambda_function_url.write.function_url, "https://", ""), "/", "")
    origin_id   = "write"
    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
  }

  ordered_cache_behavior {
    path_pattern             = "/w/*"
    target_origin_id         = "write"
    viewer_protocol_policy   = "https-only"
    allowed_methods          = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods           = ["GET", "HEAD"]
    compress                 = true
    cache_policy_id          = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" # Managed-CachingDisabled
    origin_request_policy_id = "b689b0a8-53d0-40ab-baf2-68738e2966ac" # Managed-AllViewerExceptHostHeader (cookies, headers, query)

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.gate.arn
    }
  }

  viewer_certificate {
    acm_certificate_arn      = data.aws_acm_certificate.site.arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }
}

data "aws_iam_policy_document" "bucket" {
  statement {
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.site.arn}/*"]
    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.site.arn]
    }
  }
}

resource "aws_s3_bucket_policy" "site" {
  bucket = aws_s3_bucket.site.id
  policy = data.aws_iam_policy_document.bucket.json
}

resource "aws_route53_record" "site" {
  zone_id = data.aws_route53_zone.selected.zone_id
  name    = var.domain
  type    = "A"
  alias {
    name                   = aws_cloudfront_distribution.site.domain_name
    zone_id                = aws_cloudfront_distribution.site.hosted_zone_id
    evaluate_target_health = false
  }
}

output "bucket" {
  value = aws_s3_bucket.site.bucket
}

output "distribution_id" {
  value = aws_cloudfront_distribution.site.id
}
