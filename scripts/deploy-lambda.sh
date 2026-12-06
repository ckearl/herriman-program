#!/usr/bin/env bash
# Deploys the editor backend (AWS Lambda + public Function URL) and points docs/config.js at it.
#
#   scripts/deploy-lambda.sh               create everything on first run, update the code after that
#   scripts/deploy-lambda.sh password      set a new editor password (prompts, or EDITOR_PASSWORD=…; stores only its SHA-256)
#
# What it creates (first run): IAM role herriman-program-editor (S3 read/write on the program bucket,
# CloudWatch logs), Lambda herriman-program-editor (Node 22, 2 GB, 90 s, max 3 at once), a Function URL
# that only browsers on https://ckearl.github.io may call, and a rule deleting PDF previews after 1 day.
set -euo pipefail
cd "$(dirname "$0")/.."

FN="herriman-program-editor"
ROLE="herriman-program-editor"
REGION="us-west-2"
BUCKET="herriman-choir-concert"
BASE="2026-herriman-christmas"
PUBLIC_URL="https://ckearl.com/hc26"
ORIGIN="https://ckearl.github.io"
CODE_PREFIX="editor/lambda"

aws_() { aws "$@" --region "$REGION" --output json; }

set_password() {
  local pw pw2
  if [[ -n "${EDITOR_PASSWORD:-}" ]]; then printf %s "$EDITOR_PASSWORD" | shasum -a 256 | cut -d' ' -f1; return; fi
  read -rsp "New editor password: " pw; echo
  read -rsp "Again: " pw2; echo
  [[ "$pw" == "$pw2" && ${#pw} -ge 10 ]] || { echo "Passwords differ or are shorter than 10 characters." >&2; exit 1; }
  printf %s "$pw" | shasum -a 256 | cut -d' ' -f1
}

if [[ "${1:-}" == "password" ]]; then
  hash=$(set_password)
  env=$(aws_ lambda get-function-configuration --function-name "$FN" | jq --arg h "$hash" '.Environment.Variables + {PASSWORD_SHA256: $h}')
  aws_ lambda update-function-configuration --function-name "$FN" --environment "$(jq -n --argjson v "$env" '{Variables: $v}')" >/dev/null
  echo "Password changed."; exit 0
fi

# ---- bundle ------------------------------------------------------------------
B=out/lambda-bundle
rm -rf "$B" && mkdir -p "$B/site" "$B/seed"
cp lambda/handler.mjs lambda/pdf.mjs lambda/package.json lambda/package-lock.json "$B/"
cp -R docs/print.html docs/render docs/fonts "$B/site/"
cp data/program.json "$B/seed/program.json"
(cd "$B" && npm ci --omit=dev --silent --no-audit --no-fund)
(cd "$B" && rm -f ../function.zip && zip -qr ../function.zip .)
sha=$(shasum -a 256 out/function.zip | cut -c1-16)
key="$CODE_PREFIX/function-$sha.zip"
echo "bundle: $(du -h out/function.zip | cut -f1) -> s3://$BUCKET/$key"
aws_ s3api put-object --bucket "$BUCKET" --key "$key" --body out/function.zip >/dev/null

# ---- role --------------------------------------------------------------------
if ! aws_ iam get-role --role-name "$ROLE" >/dev/null 2>&1; then
  echo "creating role $ROLE"
  aws_ iam create-role --role-name "$ROLE" --description "Herriman program editor Lambda" \
    --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  aws_ iam attach-role-policy --role-name "$ROLE" --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
  aws_ iam put-role-policy --role-name "$ROLE" --policy-name program-bucket --policy-document "$(jq -n --arg b "$BUCKET" '{
    Version: "2012-10-17",
    Statement: [
      {Effect: "Allow", Action: ["s3:GetObject", "s3:PutObject", "s3:PutObjectAcl"], Resource: "arn:aws:s3:::\($b)/*"},
      {Effect: "Allow", Action: ["s3:ListBucket"], Resource: "arn:aws:s3:::\($b)"}
    ]}')"
  sleep 10 # IAM is eventually consistent; Lambda rejects a brand-new role for a few seconds
fi
role_arn=$(aws_ iam get-role --role-name "$ROLE" | jq -r .Role.Arn)

# ---- function ----------------------------------------------------------------
if ! aws_ lambda get-function --function-name "$FN" >/dev/null 2>&1; then
  echo "Choose the editor password (the conductor will type this)."
  hash=$(set_password)
  echo "creating function $FN"
  for i in 1 2 3 4 5; do
    aws_ lambda create-function --function-name "$FN" --runtime nodejs22.x --architectures x86_64 \
      --handler handler.handler --role "$role_arn" --code "S3Bucket=$BUCKET,S3Key=$key" \
      --memory-size 2048 --timeout 90 --ephemeral-storage Size=1024 \
      --description "Herriman program editor: preview and publish ckearl.com/hc26" \
      --environment "$(jq -n --arg h "$hash" --arg b "$BUCKET" --arg base "$BASE" --arg u "$PUBLIC_URL" '{Variables: {BUCKET: $b, BASE: $base, PUBLIC_URL: $u, PASSWORD_SHA256: $h}}')" \
      >/dev/null && break
    echo "  role not ready yet, retrying…"; sleep 8
  done
  aws_ lambda wait function-active-v2 --function-name "$FN"
  aws_ lambda put-function-concurrency --function-name "$FN" --reserved-concurrent-executions 3 >/dev/null
  aws_ lambda create-function-url-config --function-name "$FN" --auth-type NONE \
    --cors "$(jq -n --arg o "$ORIGIN" '{AllowOrigins: [$o], AllowMethods: ["POST"], AllowHeaders: ["content-type"], MaxAge: 86400}')" >/dev/null
  aws_ lambda add-permission --function-name "$FN" --statement-id public-url --action lambda:InvokeFunctionUrl \
    --principal "*" --function-url-auth-type NONE >/dev/null
  aws_ lambda add-permission --function-name "$FN" --statement-id public-url-invoke --action lambda:InvokeFunction \
    --principal "*" --invoked-via-function-url >/dev/null
  # PDF previews are throwaway: delete them after a day.
  aws_ s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" --lifecycle-configuration '{"Rules":[{"ID":"expire-editor-previews","Status":"Enabled","Filter":{"Prefix":"editor/previews/"},"Expiration":{"Days":1}}]}'
else
  echo "updating function $FN"
  aws_ lambda update-function-code --function-name "$FN" --s3-bucket "$BUCKET" --s3-key "$key" >/dev/null
  aws_ lambda wait function-updated-v2 --function-name "$FN"
fi

# Remove superseded bundles (the function keeps its own copy of the code).
old=$(aws_ s3api list-objects-v2 --bucket "$BUCKET" --prefix "$CODE_PREFIX/" | jq -c --arg k "$key" '[.Contents // [] | .[] | select(.Key != $k) | {Key}]')
[[ "$old" != "[]" ]] && aws_ s3api delete-objects --bucket "$BUCKET" --delete "{\"Objects\": $old, \"Quiet\": true}" >/dev/null

url=$(aws_ lambda get-function-url-config --function-name "$FN" | jq -r .FunctionUrl)
printf '// Publish endpoint (AWS Lambda Function URL). Set by scripts/deploy-lambda.sh.\nexport const API = "%s";\n' "$url" > docs/config.js
echo "function url: $url (written to docs/config.js)"
