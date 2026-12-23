#!/usr/bin/env bash
# Build the Lambda deployment package into notion/lambda/package/.
# Run before `terraform plan/apply` in notion/terraform (CI does this too).
set -euo pipefail
cd "$(dirname "$0")"
rm -rf package
pip install -r requirements.txt -t package/ --quiet \
  --platform manylinux2014_x86_64 --implementation cp --python-version 3.12 \
  --only-binary=:all: --upgrade
cp handler.py package/
