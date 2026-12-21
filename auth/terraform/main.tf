data "aws_route53_zone" "selected" {
  name = var.zone_name
}

locals {
  prefix = "/ctbus-auth"
}

# ---- access list: who may use which app. Edited with `aws dynamodb`, never committed to git (the repo is public).
resource "aws_dynamodb_table" "access" {
  #checkov:skip=CKV_AWS_119:KMS CMK is overkill for a handful of email addresses
  #checkov:skip=CKV2_AWS_16:Autoscaling is irrelevant on-demand
  name         = "ctbus-auth-access"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "email"

  attribute {
    name = "email"
    type = "S"
  }

  point_in_time_recovery {
    enabled = true
  }

  server_side_encryption {
    enabled = true
  }
}

# ---- secrets
# google_client_id and google_client_secret are put by hand, never through Terraform or git:
#   aws ssm put-parameter --name /ctbus-auth/google_client_id --type SecureString --value ... [--overwrite]
resource "random_password" "session" {
  length  = 64
  special = false
}

resource "aws_ssm_parameter" "session_secret" {
  name  = "${local.prefix}/session_secret"
  type  = "SecureString"
  value = random_password.session.result
}

# One secret per app: the app's edge function can verify tokens for that app only, and cannot forge another app's.
resource "random_password" "app" {
  for_each = var.apps
  length   = 64
  special  = false
}

resource "aws_ssm_parameter" "app_secret" {
  for_each = var.apps
  name     = "${local.prefix}/apps/${each.key}/secret"
  type     = "SecureString"
  value    = random_password.app[each.key].result
}

# ---- lambda
data "archive_file" "lambda" {
  type        = "zip"
  source_dir  = "${path.module}/../lambda"
  output_path = "${path.module}/build/auth.zip"
}

resource "aws_iam_role" "lambda" {
  name = "ctbus-auth-lambda"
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
  name = "ctbus-auth"
  role = aws_iam_role.lambda.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["ssm:GetParameter", "ssm:GetParametersByPath"]
        Resource = ["arn:aws:ssm:us-east-1:${data.aws_caller_identity.me.account_id}:parameter${local.prefix}", "arn:aws:ssm:us-east-1:${data.aws_caller_identity.me.account_id}:parameter${local.prefix}/*"]
      },
      {
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem"]
        Resource = aws_dynamodb_table.access.arn
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.lambda.arn}:*"
      },
    ]
  })
}

data "aws_caller_identity" "me" {}

resource "aws_cloudwatch_log_group" "lambda" {
  #checkov:skip=CKV_AWS_158:KMS for these logs is overkill
  #checkov:skip=CKV_AWS_338:90 days is plenty for a personal site
  name              = "/aws/lambda/ctbus-auth"
  retention_in_days = 90
}

resource "aws_lambda_function" "auth" {
  #checkov:skip=CKV_AWS_116:No DLQ needed for a synchronous request handler
  #checkov:skip=CKV_AWS_117:No VPC needed, it only calls Google, SSM and DynamoDB
  #checkov:skip=CKV_AWS_173:Env vars hold no secrets
  #checkov:skip=CKV_AWS_272:Code signing is overkill for a personal site
  #checkov:skip=CKV_AWS_50:X-Ray not needed
  function_name                  = "ctbus-auth"
  role                           = aws_iam_role.lambda.arn
  runtime                        = "nodejs22.x"
  handler                        = "index.handler"
  filename                       = data.archive_file.lambda.output_path
  source_code_hash               = data.archive_file.lambda.output_base64sha256
  timeout                        = 10
  memory_size                    = 256
  reserved_concurrent_executions = 10

  environment {
    variables = {
      SSM_PREFIX   = local.prefix
      ACCESS_TABLE = aws_dynamodb_table.access.name
      AUTH_ORIGIN  = "https://${var.auth_domain}"
      APPS         = jsonencode(var.apps)
    }
  }

  depends_on = [aws_cloudwatch_log_group.lambda]
}

# ---- HTTP API + custom domain
resource "aws_apigatewayv2_api" "auth" {
  name          = "ctbus-auth"
  protocol_type = "HTTP"
  # Only the custom domain: the default execute-api address has no reason to serve sign-ins.
  disable_execute_api_endpoint = true
}

resource "aws_apigatewayv2_integration" "auth" {
  api_id                 = aws_apigatewayv2_api.auth.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.auth.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "default" {
  #checkov:skip=CKV_AWS_309:Public by design: this IS the sign-in endpoint
  api_id    = aws_apigatewayv2_api.auth.id
  route_key = "$default"
  target    = "integrations/${aws_apigatewayv2_integration.auth.id}"
}

resource "aws_apigatewayv2_stage" "default" {
  #checkov:skip=CKV_AWS_76:Access logging not needed, the Lambda logs requests
  api_id      = aws_apigatewayv2_api.auth.id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_burst_limit = 20
    throttling_rate_limit  = 10
  }
}

resource "aws_lambda_permission" "apigw" {
  statement_id  = "AllowAPIGateway"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.auth.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.auth.execution_arn}/*/*"
}

resource "aws_apigatewayv2_domain_name" "auth" {
  domain_name = var.auth_domain
  domain_name_configuration {
    certificate_arn = var.certificate_arn
    endpoint_type   = "REGIONAL"
    security_policy = "TLS_1_2"
  }
}

resource "aws_apigatewayv2_api_mapping" "auth" {
  api_id      = aws_apigatewayv2_api.auth.id
  domain_name = aws_apigatewayv2_domain_name.auth.id
  stage       = aws_apigatewayv2_stage.default.id
}

resource "aws_route53_record" "auth" {
  zone_id = data.aws_route53_zone.selected.zone_id
  name    = var.auth_domain
  type    = "A"
  alias {
    name                   = aws_apigatewayv2_domain_name.auth.domain_name_configuration[0].target_domain_name
    zone_id                = aws_apigatewayv2_domain_name.auth.domain_name_configuration[0].hosted_zone_id
    evaluate_target_health = false
  }
}
