provider "aws" {
  region = "us-east-1"
}

data "archive_file" "spotify_playlists" {
  type        = "zip"
  source_file = "${path.module}/../lambda/index.js"
  output_path = "${path.module}/../lambda/spotify-playlists.zip"
}

resource "aws_iam_role" "spotify_lambda" {
  name = "spotify-playlists-role"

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

resource "aws_iam_role_policy_attachment" "spotify_lambda_basic" {
  role       = aws_iam_role.spotify_lambda.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

data "aws_caller_identity" "me" {}

# The Spotify client credentials are SecureString parameters put by hand (never through Terraform, so they
# stay out of state). See the header of lambda/index.js. The role's boundary also caps this to /ctbus-site/*.
resource "aws_iam_role_policy" "spotify_secrets" {
  name = "read-spotify-credentials"
  role = aws_iam_role.spotify_lambda.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = ["ssm:GetParameters"]
      Resource = [
        "arn:aws:ssm:us-east-1:${data.aws_caller_identity.me.account_id}:parameter/ctbus-site/spotify/client_id",
        "arn:aws:ssm:us-east-1:${data.aws_caller_identity.me.account_id}:parameter/ctbus-site/spotify/client_secret",
        "arn:aws:ssm:us-east-1:${data.aws_caller_identity.me.account_id}:parameter/ctbus-site/spotify/refresh_token",
      ]
    }]
  })
}

resource "aws_lambda_function" "spotify_playlists" {
  function_name                  = "spotify-playlists"
  role                           = aws_iam_role.spotify_lambda.arn
  handler                        = "index.handler"
  runtime                        = "nodejs22.x"
  filename                       = data.archive_file.spotify_playlists.output_path
  source_code_hash               = data.archive_file.spotify_playlists.output_base64sha256
  timeout                        = 15
  reserved_concurrent_executions = 10
  depends_on                     = [aws_iam_role_policy.spotify_secrets]
}

resource "aws_lambda_function_url" "spotify_playlists" {
  #checkov:skip=CKV_AWS_258:Lambda URL is intentionally public — CORS-gated Spotify proxy for the portfolio frontend
  function_name      = aws_lambda_function.spotify_playlists.arn
  authorization_type = "NONE"
}

resource "aws_lambda_permission" "spotify_playlists_url" {
  #checkov:skip=CKV_AWS_301:Lambda is intentionally publicly accessible via function URL
  statement_id           = "AllowPublicAccess"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.spotify_playlists.function_name
  principal              = "*"
  function_url_auth_type = aws_lambda_function_url.spotify_playlists.authorization_type
}

output "spotify_playlists_url" {
  value = aws_lambda_function_url.spotify_playlists.function_url
}
