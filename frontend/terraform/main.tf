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
  # `npm run build` (frontend/) writes the site here; CI builds before every plan and apply.
  dist_dir = "${path.root}/../dist"
  # config.js is generated below (it carries the environment name and the playlists URL), so the build's
  # local-development default is skipped.
  # Page files (index.html at any depth) are uploaded after the hashed assets they point to.
  page_files = setunion(fileset(local.dist_dir, "*/index.html"), fileset(local.dist_dir, "*/*/index.html"))
  dist_files = setsubtract(fileset(local.dist_dir, "**"), concat(["config.js", "index.html"], tolist(local.page_files)))
  site_config = join("", [
    "window.__SITE__ = ",
    jsonencode({
      env          = local.env
      playlistsUrl = data.terraform_remote_state.spotify.outputs.spotify_playlists_url
    }),
    ";\n",
  ])
  # Fingerprinted build output never changes under its name; everything else must be revalidated.
  cache_control = {
    hashed  = "public, max-age=31536000, immutable"
    shell   = "no-cache"
    static  = "public, max-age=300"
    nocache = "no-cache, no-store, must-revalidate"
  }
  mime_types = {
    html  = "text/html"
    js    = "application/javascript"
    css   = "text/css"
    vue   = "text/plain"
    json  = "application/json"
    png   = "image/png"
    gif   = "image/gif"
    ico   = "image/x-icon"
    pdf   = "application/pdf"
    pptx  = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    txt   = "text/plain; charset=utf-8"
    md    = "text/markdown; charset=utf-8"
    dtd   = "application/xml-dtd"
    nb    = "text/plain"
    xml   = "application/xml"
    svg   = "image/svg+xml"
    webp  = "image/webp"
    jpg   = "image/jpeg"
    jpeg  = "image/jpeg"
    woff  = "font/woff"
    woff2 = "font/woff2"
    ttf   = "font/ttf"
    map   = "application/json"
  }
  aliases = distinct(concat([local.hostname], var.additional_aliases, local.env_aliases))
}

# Fails the plan, before anything is uploaded or deleted, if the build is missing or stale in a way that
# would break the site. An empty fileset would otherwise delete every object in the bucket.
resource "terraform_data" "build_guard" {
  lifecycle {
    precondition {
      condition     = fileexists("${local.dist_dir}/index.html")
      error_message = "frontend/dist/index.html is missing: run `npm ci && npm run build` in frontend/ first."
    }
    precondition {
      condition     = "https://${data.terraform_remote_state.assets.outputs.domain_name}" == var.assets_base_url
      error_message = "The assets domain changed. Update ASSETS_BASE_URL in frontend/vite.config.mjs and var.assets_base_url together, then rebuild."
    }
  }
}

resource "aws_s3_object" "site" {
  for_each = local.dist_files
  bucket   = aws_s3_bucket.this.id
  key      = each.key
  source   = "${local.dist_dir}/${each.key}"
  etag     = filemd5("${local.dist_dir}/${each.key}")
  content_type = lookup(
    local.mime_types,
    lower(element(reverse(split(".", each.key)), 0)),
    "application/octet-stream",
  )
  cache_control = (
    local.env != "main" ? local.cache_control.nocache :
    startswith(each.key, "assets/") ? local.cache_control.hashed :
    each.key == "index.html" ? local.cache_control.shell :
    local.cache_control.static
  )
  depends_on = [terraform_data.build_guard]
}

moved {
  from = aws_s3_object.site["index.html"]
  to   = aws_s3_object.index
}

# Uploaded last, so the page never points at hashed files that are not in the bucket yet.
resource "aws_s3_object" "index" {
  bucket        = aws_s3_bucket.this.id
  key           = "index.html"
  source        = "${local.dist_dir}/index.html"
  etag          = filemd5("${local.dist_dir}/index.html")
  content_type  = "text/html"
  cache_control = local.env == "main" ? local.cache_control.shell : local.cache_control.nocache
  depends_on    = [terraform_data.build_guard, aws_s3_object.site, aws_s3_object.config]
}

resource "aws_s3_object" "pages" {
  for_each      = local.page_files
  bucket        = aws_s3_bucket.this.id
  key           = each.key
  source        = "${local.dist_dir}/${each.key}"
  etag          = filemd5("${local.dist_dir}/${each.key}")
  content_type  = "text/html"
  cache_control = local.env == "main" ? local.cache_control.shell : local.cache_control.nocache
  depends_on    = [terraform_data.build_guard, aws_s3_object.site]
}

resource "aws_s3_object" "config" {
  bucket        = aws_s3_bucket.this.id
  key           = "config.js"
  content       = local.site_config
  content_type  = "application/javascript"
  cache_control = local.env == "main" ? local.cache_control.shell : local.cache_control.nocache
  etag          = md5(local.site_config)
}

# Access to the bucket is through Origin Access Control (#272); the legacy Origin Access Identity is gone.
resource "aws_cloudfront_origin_access_control" "this" {
  name                              = "${local.bucket_name}-oac"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

data "aws_iam_policy_document" "allow_cloudfront" {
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
  runtime = "cloudfront-js-2.0"
  publish = true
  # The prerendered page list comes from the build (dist/prerendered.json), so the function never points at a
  # file that is not in the bucket.
  code = replace(
    file("${path.module}/spa-redirect.js"),
    "JSON.parse(\"[]\")",
    jsonencode(jsondecode(file("${local.dist_dir}/prerendered.json"))),
  )
}

module "security_headers" {
  source                  = "../../modules/security-headers"
  name                    = "${local.bucket_name}-security-headers"
  content_security_policy = "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net https://cdn.plot.ly; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; font-src 'self' data: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; img-src 'self' data: https:; connect-src 'self' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://*.charliebushman.com https://*.execute-api.us-east-1.amazonaws.com https://*.lambda-url.us-east-1.on.aws; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
}

moved {
  from = aws_cloudfront_response_headers_policy.security_headers
  to   = module.security_headers.aws_cloudfront_response_headers_policy.this
}

resource "aws_cloudfront_distribution" "this" {
  #checkov:skip=CKV2_AWS_32:The response headers policy is attached from the shared security_headers module, which Checkov cannot resolve
  #checkov:skip=CKV_AWS_86:CloudFront access logging not required for a personal portfolio
  enabled             = true
  default_root_object = "index.html"
  aliases             = local.aliases

  origin {
    domain_name              = aws_s3_bucket.this.bucket_regional_domain_name
    origin_id                = "s3-frontend"
    origin_access_control_id = aws_cloudfront_origin_access_control.this.id
  }

  default_cache_behavior {
    target_origin_id           = "s3-frontend"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS"]
    cached_methods             = ["GET", "HEAD", "OPTIONS"]
    response_headers_policy_id = module.security_headers.id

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
