variable "zone_name" {
  type    = string
  default = "charliebushman.com"
}

variable "domain" {
  type    = string
  default = "fam.charliebushman.com"
}

variable "auth_domain" {
  type    = string
  default = "auth.charliebushman.com"
}

variable "certificate_arn" {
  type        = string
  description = "ACM certificate ARN (us-east-1, covers *.charliebushman.com)"
  default     = "arn:aws:acm:us-east-1:832242454463:certificate/f7e30d65-53f8-4852-834a-32d29ca145eb"
}
