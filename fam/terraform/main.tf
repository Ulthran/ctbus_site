# fam.charliebushman.com: a family sandbox for small single-page sites. See ../README.md.
# Applied by hand (like auth/): it needs the app secret that the auth stack creates for app "fam".

data "aws_route53_zone" "selected" {
  name = var.zone_name
}

data "aws_caller_identity" "me" {}

locals {
  account_id   = data.aws_caller_identity.me.account_id
  secret_param = "/ctbus-auth/apps/fam/secret"
}

# ---- storage: sites/<slug>/... (site files) and data/<slug>/<key>.json (site data), kept apart so a redeploy can never touch data.
resource "aws_s3_bucket" "fam" {
  #checkov:skip=CKV_AWS_18:Access logging is overkill for a family sandbox
  #checkov:skip=CKV_AWS_144:Cross-region replication is overkill
  #checkov:skip=CKV2_AWS_62:No event notifications needed
  #checkov:skip=CKV_AWS_145:SSE-S3 is enough, there is no sensitive data
  bucket = "ctbus-fam-${local.account_id}"
}

resource "aws_s3_bucket_public_access_block" "fam" {
  bucket                  = aws_s3_bucket.fam.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_versioning" "fam" {
  bucket = aws_s3_bucket.fam.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "fam" {
  bucket = aws_s3_bucket.fam.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# Versioning is the undo button for an overwritten site or data value; old versions expire after 90 days.
resource "aws_s3_bucket_lifecycle_configuration" "fam" {
  bucket = aws_s3_bucket.fam.id
  rule {
    id     = "expire-old-versions"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days = 90
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }
}

# ---- lambda
data "archive_file" "lambda" {
  type        = "zip"
  source_dir  = "${path.module}/../lambda"
  output_path = "${path.module}/build/fam.zip"
}

resource "aws_iam_role" "lambda" {
  name = "ctbus-fam-lambda"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "lambda.amazonaws.com" }
    }]
  })
}

resource "aws_iam_role_policy" "lambda" {
  name = "ctbus-fam"
  role = aws_iam_role.lambda.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
        Resource = "${aws_s3_bucket.fam.arn}/*"
      },
      {
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = aws_s3_bucket.fam.arn
      },
      {
        Effect   = "Allow"
        Action   = ["ssm:GetParameter"]
        Resource = "arn:aws:ssm:us-east-1:${local.account_id}:parameter${local.secret_param}"
      },
      {
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem"]
        Resource = "arn:aws:dynamodb:us-east-1:${local.account_id}:table/ctbus-auth-access"
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.lambda.arn}:*"
      },
    ]
  })
}

resource "aws_cloudwatch_log_group" "lambda" {
  #checkov:skip=CKV_AWS_158:KMS for these logs is overkill
  #checkov:skip=CKV_AWS_338:90 days is plenty for a family sandbox
  name              = "/aws/lambda/ctbus-fam"
  retention_in_days = 90
}

resource "aws_lambda_function" "fam" {
  #checkov:skip=CKV_AWS_116:No DLQ needed for a synchronous request handler
  #checkov:skip=CKV_AWS_117:No VPC needed, it only calls S3, SSM and DynamoDB
  #checkov:skip=CKV_AWS_173:Env vars hold no secrets
  #checkov:skip=CKV_AWS_272:Code signing is overkill for a family sandbox
  #checkov:skip=CKV_AWS_50:X-Ray not needed
  function_name                  = "ctbus-fam"
  role                           = aws_iam_role.lambda.arn
  runtime                        = "nodejs22.x"
  handler                        = "index.handler"
  filename                       = data.archive_file.lambda.output_path
  source_code_hash               = data.archive_file.lambda.output_base64sha256
  timeout                        = 20
  memory_size                    = 512
  reserved_concurrent_executions = 10

  environment {
    variables = {
      BUCKET       = aws_s3_bucket.fam.id
      SECRET_PARAM = local.secret_param
      ACCESS_TABLE = "ctbus-auth-access"
      ORIGIN       = "https://${var.domain}"
      AUTH_ORIGIN  = "https://${var.auth_domain}"
    }
  }

  depends_on = [aws_cloudwatch_log_group.lambda]
}

# ---- HTTP API + custom domain (no CloudFront: pages are per-user and never cached)
resource "aws_apigatewayv2_api" "fam" {
  name                         = "ctbus-fam"
  protocol_type                = "HTTP"
  disable_execute_api_endpoint = true
}

resource "aws_apigatewayv2_integration" "fam" {
  api_id                 = aws_apigatewayv2_api.fam.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.fam.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "default" {
  #checkov:skip=CKV_AWS_309:Authorization happens in the Lambda: browser pages use the family sign-in cookie, /mcp uses OAuth bearer tokens
  api_id    = aws_apigatewayv2_api.fam.id
  route_key = "$default"
  target    = "integrations/${aws_apigatewayv2_integration.fam.id}"
}

resource "aws_apigatewayv2_stage" "default" {
  #checkov:skip=CKV_AWS_76:Access logging not needed, the Lambda logs every change (who, what, which site)
  api_id      = aws_apigatewayv2_api.fam.id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_burst_limit = 40
    throttling_rate_limit  = 20
  }
}

resource "aws_lambda_permission" "apigw" {
  statement_id  = "AllowAPIGateway"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.fam.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.fam.execution_arn}/*/*"
}

resource "aws_apigatewayv2_domain_name" "fam" {
  domain_name = var.domain
  domain_name_configuration {
    certificate_arn = var.certificate_arn
    endpoint_type   = "REGIONAL"
    security_policy = "TLS_1_2"
  }
}

resource "aws_apigatewayv2_api_mapping" "fam" {
  api_id      = aws_apigatewayv2_api.fam.id
  domain_name = aws_apigatewayv2_domain_name.fam.id
  stage       = aws_apigatewayv2_stage.default.id
}

resource "aws_route53_record" "fam" {
  zone_id = data.aws_route53_zone.selected.zone_id
  name    = var.domain
  type    = "A"
  alias {
    name                   = aws_apigatewayv2_domain_name.fam.domain_name_configuration[0].target_domain_name
    zone_id                = aws_apigatewayv2_domain_name.fam.domain_name_configuration[0].hosted_zone_id
    evaluate_target_health = false
  }
}
