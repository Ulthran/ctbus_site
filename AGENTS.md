# Dear agents

See [CLAUDE.md](CLAUDE.md) for the repo layout, CI workflows and the dependency policy (exact pins, 21-day minimum age).

## Before committing changes

- Lint code
  - `prettier --config .prettierrc.json --write "frontend/**/*.{js,vue,css,html}" "spotify/lambda/**/*.js" "auth/**/*.{js,mjs}" "wh40k/app/static/*.js" "wh40k/test/*.js"`
  - `terraform fmt -recursive`
- Validate what you can
  - `terraform init -backend=false && terraform validate` in each Terraform directory you touched
  - `node --test "frontend/test/*.test.js" "auth/test/*.test.mjs" "spotify/test/*.test.js" "wh40k/test/*.test.js"` and `python3 -m unittest discover -s wh40k/test -p "test_*.py"`
- Never commit secrets, account IDs of private accounts, or Terraform state. Secrets live in SSM Parameter Store and are put by hand.
