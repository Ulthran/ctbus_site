provider "aws" {
  region = "us-east-1"
}


data "aws_route53_zone" "selected" {
  name = var.zone_name
}


# Remote states for other services

data "terraform_remote_state" "spotify" {
  backend = "s3"
  config = {
    bucket = "ctbus-tfstates"
    key    = "ctbus_site/spotify.tfstate"
    region = "us-east-1"
  }
}

data "terraform_remote_state" "assets" {
  backend = "s3"
  config = {
    bucket = "ctbus-tfstates"
    key    = "ctbus_site/assets.tfstate"
    region = "us-east-1"
  }
}

resource "aws_s3_bucket" "this" {
  #checkov:skip=CKV_AWS_145:KMS encryption for S3 is overkill for a personal portfolio site
  bucket = local.bucket_name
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
  env         = terraform.workspace
  bucket_name = "${var.bucket_name}-${local.env}"
  hostname    = local.env == "main" ? "charliebushman.com" : "${local.env}.charliebushman.com"
  env_aliases = local.env == "main" ? ["www.charliebushman.com"] : []
  site_dir    = "${path.root}/../src"
  site_files  = fileset(local.site_dir, "**")
  placeholders = {
    "SPOTIFY_PLAYLISTS_URL" = data.terraform_remote_state.spotify.outputs.spotify_playlists_url
    "ASSETS_BASE_URL"       = "https://${data.terraform_remote_state.assets.outputs.domain_name}"
    "ENV_NAME"              = local.env
  }
  processed_files = {
    for f in local.site_files :
    f => replace(
      replace(
        replace(
          file("${local.site_dir}/${f}"),
          "SPOTIFY_PLAYLISTS_URL",
          local.placeholders["SPOTIFY_PLAYLISTS_URL"]
        ),
        "ASSETS_BASE_URL",
        local.placeholders["ASSETS_BASE_URL"]
      ),
      "ENV_NAME",
      local.placeholders["ENV_NAME"]
    )
  }
  mime_types = {
    html = "text/html"
    js   = "application/javascript"
    css  = "text/css"
    vue  = "text/plain"
    json = "application/json"
    png  = "image/png"
    gif  = "image/gif"
    ico  = "image/x-icon"
    pdf  = "application/pdf"
    pptx = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    txt  = "text/plain"
    dtd  = "application/xml-dtd"
    nb   = "text/plain"
  }
  aliases = distinct(concat([local.hostname], var.additional_aliases, local.env_aliases))
}

resource "aws_s3_object" "site" {
  for_each = local.processed_files
  bucket   = aws_s3_bucket.this.id
  key      = each.key
  content  = each.value
  content_type = lookup(
    local.mime_types,
    lower(element(reverse(split(".", each.key)), 0)),
    "text/plain",
  )
  cache_control = local.env == "main" ? null : "no-cache, no-store, must-revalidate"
  etag          = md5(each.value)
}

resource "aws_cloudfront_origin_access_identity" "this" {
  comment = "Website access"
}

# Origin Access Control replaces the legacy Origin Access Identity (#272), in three steps so there is never a gap:
#   1. (this change) create the OAC and let the bucket policy allow both the OAI and this distribution via OAC;
#   2. switch the distribution origin to the OAC once step 1 is deployed;
#   3. remove the OAI and its bucket-policy statement.
resource "aws_cloudfront_origin_access_control" "this" {
  name                              = "${local.bucket_name}-oac"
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

resource "aws_cloudfront_function" "spa_rewrite" {
  name    = "${local.bucket_name}-spa-rewrite"
  runtime = "cloudfront-js-1.0"
  publish = true
  code    = file("${path.module}/spa-redirect.js")
}

resource "aws_cloudfront_response_headers_policy" "security_headers" {
  name = "${local.bucket_name}-security-headers"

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
    content_security_policy {
      content_security_policy = "default-src 'self'; script-src 'self' 'unsafe-eval' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://cdn.plot.ly; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; font-src 'self' data: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; img-src 'self' data: https:; connect-src 'self' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://*.charliebushman.com https://*.execute-api.us-east-1.amazonaws.com https://*.lambda-url.us-east-1.on.aws; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
      override                = true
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
  aliases             = local.aliases

  origin {
    domain_name = aws_s3_bucket.this.bucket_regional_domain_name
    origin_id   = "s3-frontend"
    s3_origin_config {
      origin_access_identity = aws_cloudfront_origin_access_identity.this.cloudfront_access_identity_path
    }
  }

  default_cache_behavior {
    target_origin_id           = "s3-frontend"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS"]
    cached_methods             = ["GET", "HEAD", "OPTIONS"]
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security_headers.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.spa_rewrite.arn
    }

    forwarded_values {
      query_string = false
      cookies { forward = "none" }
    }
  }

  dynamic "custom_error_response" {
    for_each = {
      403 = { response_code = 404, response_page_path = "/404.html" }
      404 = { response_code = 404, response_page_path = "/404.html" }
      500 = { response_code = 500, response_page_path = "/50x.html" }
      502 = { response_code = 500, response_page_path = "/50x.html" }
      503 = { response_code = 500, response_page_path = "/50x.html" }
      504 = { response_code = 500, response_page_path = "/50x.html" }
    }
    content {
      error_code         = custom_error_response.key
      response_code      = custom_error_response.value.response_code
      response_page_path = custom_error_response.value.response_page_path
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
  for_each = toset(local.aliases)
  zone_id  = data.aws_route53_zone.selected.zone_id
  name     = each.value
  type     = "A"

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
  value = local.aliases[0]
}
