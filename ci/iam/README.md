# GitHub Actions deploy role

The CI role `github-actions-deploy` is not managed by Terraform (CI must not be able to edit its own permissions).
These files are the source of truth; apply them by hand after changing them.

| File | AWS object |
| --- | --- |
| `trust-policy.json` | the role's trust policy |
| `deploy-policy.json` | managed policy `github-actions-deploy-policy` |
| `lambda-boundary.json` | managed policy `ctbus-ci-lambda-boundary`, the permissions boundary of every Lambda role CI manages |

```bash
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
aws iam create-policy-version --set-as-default --policy-document file://ci/iam/deploy-policy.json \
  --policy-arn "arn:aws:iam::$ACCOUNT:policy/github-actions-deploy-policy"
aws iam update-assume-role-policy --role-name github-actions-deploy --policy-document file://ci/iam/trust-policy.json
```

IAM keeps five policy versions; delete an old one with `aws iam delete-policy-version` when full.
Roll back with `aws iam set-default-policy-version`.

## Who can use the role

- Jobs running on `master`.
- Jobs in the GitHub `preview` environment (the frontend PR preview), which wait for a reviewer's approval.

## When adding a service

The policy names resources. A new Lambda function, role, bucket, CloudFront distribution or DNS record needs adding
here first, or the deploy fails with `AccessDenied`. A new Lambda role must set
`permissions_boundary` to `ctbus-ci-lambda-boundary`, and anything it needs beyond logs must be added to
`lambda-boundary.json`.

The auth service is applied by hand, so the role has no access to it or its state file.
