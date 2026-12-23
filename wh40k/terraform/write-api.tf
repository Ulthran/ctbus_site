# Write API for the roster builder: DynamoDB table + one Lambda behind CloudFront at /w/*.
# The Lambda verifies the same gate cookie as gate.js (same secret), so only allowlisted users can read or write.

resource "aws_dynamodb_table" "store" {
  #checkov:skip=CKV_AWS_119:AWS-owned key is fine for a hobby game-roster table
  name                        = "wh40k-store"
  billing_mode                = "PAY_PER_REQUEST"
  hash_key                    = "pk"
  range_key                   = "sk"
  deletion_protection_enabled = true

  attribute {
    name = "pk"
    type = "S"
  }
  attribute {
    name = "sk"
    type = "S"
  }
  point_in_time_recovery {
    enabled = true
  }
}

data "archive_file" "write" {
  type        = "zip"
  output_path = "${path.module}/.build/write.zip"
  source {
    content  = file("${path.module}/../app/store.py")
    filename = "store.py"
  }
  source {
    content  = file("${path.module}/../lambda/handler.py")
    filename = "handler.py"
  }
}

data "aws_iam_policy_document" "write_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "write" {
  name               = "wh40k-write"
  assume_role_policy = data.aws_iam_policy_document.write_assume.json
}

data "aws_iam_policy_document" "write" {
  statement {
    actions   = ["dynamodb:GetItem", "dynamodb:Query", "dynamodb:PutItem", "dynamodb:DeleteItem"]
    resources = [aws_dynamodb_table.store.arn]
  }
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.write.arn}:*"]
  }
}

resource "aws_iam_role_policy" "write" {
  name   = "wh40k-write"
  role   = aws_iam_role.write.id
  policy = data.aws_iam_policy_document.write.json
}

resource "aws_cloudwatch_log_group" "write" {
  #checkov:skip=CKV_AWS_158:Default encryption is fine for these logs
  #checkov:skip=CKV_AWS_338:Short retention is intended for a hobby app
  name              = "/aws/lambda/wh40k-write"
  retention_in_days = 30
}

resource "aws_lambda_function" "write" {
  #checkov:skip=CKV_AWS_117:No VPC needed
  #checkov:skip=CKV_AWS_116:Synchronous API, no DLQ
  #checkov:skip=CKV_AWS_173:Env vars hold only the gate secret already present in the CloudFront function
  #checkov:skip=CKV_AWS_272:Code signing not used for this hobby app
  #checkov:skip=CKV_AWS_115:Concurrency left at the account default
  #checkov:skip=CKV_AWS_50:X-Ray not needed
  function_name    = "wh40k-write"
  role             = aws_iam_role.write.arn
  runtime          = "python3.12"
  handler          = "handler.lambda_handler"
  filename         = data.archive_file.write.output_path
  source_code_hash = data.archive_file.write.output_base64sha256
  memory_size      = 256
  timeout          = 10
  environment {
    variables = {
      APP         = "wh40k"
      TABLE       = aws_dynamodb_table.store.name
      GATE_SECRET = data.aws_ssm_parameter.gate_secret.value
    }
  }
  depends_on = [aws_cloudwatch_log_group.write]
}

# Public function URL on purpose: CloudFront reaches it without signing, and the Lambda itself rejects any
# request that lacks a valid, unexpired gate cookie for this app.
resource "aws_lambda_function_url" "write" {
  #checkov:skip=CKV_AWS_258:Auth is the signed gate cookie, verified in the function
  function_name      = aws_lambda_function.write.function_name
  authorization_type = "NONE"
}

resource "aws_lambda_permission" "write_url" {
  #checkov:skip=CKV_AWS_301:The function URL is public by design; handler.py verifies the signed gate cookie on every request.
  statement_id           = "FunctionURLAllowPublicAccess"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.write.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

output "table" {
  value = aws_dynamodb_table.store.name
}
