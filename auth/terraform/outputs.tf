output "auth_origin" {
  value = "https://${var.auth_domain}"
}

output "access_table" {
  value = aws_dynamodb_table.access.name
}

output "app_secret_parameters" {
  description = "SSM parameter names a gated site's stack reads to fill gate.js"
  value       = { for k, p in aws_ssm_parameter.app_secret : k => p.name }
}
