terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.75.0"
    }
  }

  backend "s3" {
    bucket       = "ctbus-tfstates"
    key          = "ctbus_site/frontend.tfstate"
    region       = "us-east-1"
    use_lockfile = true
    encrypt      = true
  }
}
