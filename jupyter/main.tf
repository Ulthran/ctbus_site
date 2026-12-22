provider "aws" {
  region = "us-east-1"
}

data "aws_route53_zone" "selected" {
  name = var.zone_name
}

resource "aws_s3_bucket" "this" {
  #checkov:skip=CKV_AWS_145:KMS encryption for S3 is overkill for a personal portfolio site
  bucket = var.bucket_name
}

resource "aws_s3_bucket_public_access_block" "this" {
  bucket = aws_s3_bucket.this.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_versioning" "this" {
  bucket = aws_s3_bucket.this.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "this" {
  bucket = aws_s3_bucket.this.id

  rule {
    id     = "expire-old-versions"
    status = "Enabled"

    noncurrent_version_expiration {
      noncurrent_days = 90
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }
}

locals {
  dist_dir   = "${path.root}/dist"
  dist_files = fileset(local.dist_dir, "**")
  mime_types = {
    html        = "text/html"
    js          = "application/javascript"
    css         = "text/css"
    json        = "application/json"
    png         = "image/png"
    gif         = "image/gif"
    ico         = "image/x-icon"
    pdf         = "application/pdf"
    txt         = "text/plain"
    ipynb       = "application/x-ipynb+json"
    py          = "text/x-python"
    webmanifest = "application/manifest+json"
    whl         = "application/zip"
    smk         = "text/x-snakefile"
    yaml        = "application/x-yaml"
  }

  alias = var.hostname
}

# Refuse to plan/apply with an empty build: an empty fileset would otherwise
# delete every object from the live site.
resource "terraform_data" "dist_guard" {
  lifecycle {
    precondition {
      condition     = contains(tolist(local.dist_files), "index.html")
      error_message = "jupyter/dist/index.html is missing. Run `jupyter lite build --contents content --output-dir dist` first."
    }
  }
}

resource "aws_s3_object" "asset" {
  for_each     = { for f in local.dist_files : f => f }
  bucket       = aws_s3_bucket.this.id
  key          = each.key
  source       = "${local.dist_dir}/${each.value}"
  content_type = lower(basename(each.key)) == "snakefile" ? "text/x-snakefile" : lookup(local.mime_types, lower(element(reverse(split(".", basename(each.key))), 0)), "binary/octet-stream")
  source_hash  = filesha256("${local.dist_dir}/${each.value}")
}

resource "aws_cloudfront_origin_access_identity" "this" {
  comment = "Jupyter access"
}

# Origin Access Control replaces the legacy Origin Access Identity (#272), in three steps so there is never a gap:
#   1. (this change) create the OAC and let the bucket policy allow both the OAI and this distribution via OAC;
#   2. switch the distribution origin to the OAC once step 1 is deployed;
#   3. remove the OAI and its bucket-policy statement.
resource "aws_cloudfront_origin_access_control" "this" {
  name                              = "${var.bucket_name}-oac"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

data "aws_iam_policy_document" "allow_cloudfront" {
  # Legacy OAI access (removed in the follow-up once the distribution serves through OAC).
  statement {
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.this.arn}/*"]
    principals {
      type        = "AWS"
      identifiers = [aws_cloudfront_origin_access_identity.this.iam_arn]
    }
  }

  statement {
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.this.arn}/*"]
    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.this.arn]
    }
  }
}

resource "aws_s3_bucket_policy" "allow_cloudfront" {
  bucket = aws_s3_bucket.this.id
  policy = data.aws_iam_policy_document.allow_cloudfront.json
}

resource "aws_cloudfront_response_headers_policy" "security_headers" {
  name = "${var.bucket_name}-security-headers"

  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 31536000
      include_subdomains         = true
      preload                    = true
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
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }
  }

  custom_headers_config {
    items {
      header   = "Permissions-Policy"
      value    = "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
      override = true
    }
  }
}

resource "aws_cloudfront_distribution" "this" {
  #checkov:skip=CKV_AWS_86:CloudFront access logging not required for a personal portfolio
  enabled             = true
  default_root_object = "index.html"
  aliases             = [local.alias]

  origin {
    domain_name = aws_s3_bucket.this.bucket_regional_domain_name
    origin_id   = "jupyter-bucket"
    s3_origin_config {
      origin_access_identity = aws_cloudfront_origin_access_identity.this.cloudfront_access_identity_path
    }
  }

  default_cache_behavior {
    target_origin_id           = "jupyter-bucket"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS"]
    cached_methods             = ["GET", "HEAD", "OPTIONS"]
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security_headers.id
    forwarded_values {
      query_string = false
      cookies { forward = "none" }
    }
  }

  price_class = "PriceClass_100"
  viewer_certificate {
    acm_certificate_arn      = var.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2025"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }
}

resource "aws_route53_record" "cdn" {
  zone_id = data.aws_route53_zone.selected.zone_id
  name    = local.alias
  type    = "A"

  alias {
    name                   = aws_cloudfront_distribution.this.domain_name
    zone_id                = aws_cloudfront_distribution.this.hosted_zone_id
    evaluate_target_health = false
  }
}

output "bucket_name" {
  value = aws_s3_bucket.this.bucket
}

output "cloudfront_domain" {
  value = aws_cloudfront_distribution.this.domain_name
}

output "domain_name" {
  value = local.alias
}
