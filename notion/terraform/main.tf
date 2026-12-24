provider "aws" {
  region = "us-east-1"
}

# ---------------------------------------------------------------------------
# Lambda package
# ---------------------------------------------------------------------------
# The package directory is built by notion/lambda/build.sh before Terraform
# runs (the notion workflow does this); archive_file is evaluated at plan time,
# so it must already exist.

data "archive_file" "notion_automations" {
  type        = "zip"
  source_dir  = "${path.module}/../lambda/package"
  output_path = "${path.module}/../lambda/notion-automations.zip"
}

# ---------------------------------------------------------------------------
# IAM
# ---------------------------------------------------------------------------

resource "aws_iam_role" "notion_automations" {
  name = "notion-automations-role"

  # CI may only write this role while the boundary is attached, see ci/iam/README.md
  permissions_boundary = "arn:aws:iam::832242454463:policy/ctbus-ci-lambda-boundary"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Action    = "sts:AssumeRole"
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
    }]
  })
}

resource "aws_iam_role_policy_attachment" "notion_automations_basic" {
  role       = aws_iam_role.notion_automations.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

data "aws_caller_identity" "me" {}

# The Notion token is a SecureString parameter put by hand (never through Terraform, so it stays out of
# state). See the header of lambda/handler.py. The role's boundary also caps this to /ctbus-site/*.
resource "aws_iam_role_policy" "notion_token" {
  name = "read-notion-token"
  role = aws_iam_role.notion_automations.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["ssm:GetParameter"]
      Resource = "arn:aws:ssm:us-east-1:${data.aws_caller_identity.me.account_id}:parameter/ctbus-site/notion/token"
    }]
  })
}

# ---------------------------------------------------------------------------
# Lambda
# ---------------------------------------------------------------------------

resource "aws_lambda_function" "notion_automations" {
  #checkov:skip=CKV_AWS_173:The environment holds only non-secret Notion database IDs; the token is in SSM
  function_name                  = "notion-automations"
  role                           = aws_iam_role.notion_automations.arn
  handler                        = "handler.handler"
  runtime                        = "python3.12"
  filename                       = data.archive_file.notion_automations.output_path
  source_code_hash               = data.archive_file.notion_automations.output_base64sha256
  timeout                        = 60
  reserved_concurrent_executions = 5

  environment {
    variables = {
      NOTION_AUTOMATIONS_DB_ID = var.notion_automations_db_id
      NOTION_TASKS_DB_ID       = var.notion_tasks_db_id
    }
  }
}

# ---------------------------------------------------------------------------
# EventBridge — daily at 3am EST (8am UTC)
# ---------------------------------------------------------------------------

resource "aws_cloudwatch_event_rule" "notion_automations_daily" {
  name                = "notion-automations-daily"
  schedule_expression = "cron(0 8 * * ? *)"
}

resource "aws_cloudwatch_event_target" "notion_automations" {
  rule      = aws_cloudwatch_event_rule.notion_automations_daily.name
  target_id = "NotionAutomations"
  arn       = aws_lambda_function.notion_automations.arn
}

resource "aws_lambda_permission" "notion_automations_eventbridge" {
  statement_id  = "AllowEventBridge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.notion_automations.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.notion_automations_daily.arn
}
