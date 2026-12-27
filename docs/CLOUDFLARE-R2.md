# Cloudflare R2 ClickOnce Hosting Setup

Host MouseTrail's ClickOnce (.NET streaming install + automatic updates) on
**Cloudflare R2** with zero egress fees, full `Content-Length` download progress
bars, unlimited version history, and automatic HTTPS on your custom domain.

## 1. Create an R2 bucket and attach a Custom Domain

1. In the **Cloudflare Dashboard**, open **R2 Object Storage → Create bucket**.
2. Choose a bucket name (for example, `mousetrail-releases`) and create it.
3. Open the bucket's **Settings → Public access → Custom Domains → Connect Domain**.
4. Attach a subdomain on your Cloudflare-managed zone (for example, `mousetrail.xyu.net.au` or `install.xyu.net.au`).
5. Wait until the domain status shows **Active** (HTTPS is provisioned automatically).

## 2. Bypass edge cache for ClickOnce manifests

So installed Windows apps detect new releases immediately on startup, add a
**Cache Rule** on your domain (**Caching → Cache Rules → Create rule**):

- **When incoming requests match:**
  - Hostname equals your R2 custom domain (for example, `mousetrail.xyu.net.au`)
  - **AND** (URI Path ends with `.application` **OR** URI Path ends with `.manifest`)
- **Then:** **Bypass cache**

`.deploy` files live under versioned folders (`ApplicationFiles/2.0.0.0/...`)
and are uploaded with `Cache-Control: public, max-age=31536000, immutable`, so
they stay fast and cached globally forever.

## 3. Create a bucket-scoped R2 API Token

1. In Cloudflare, go to **R2 Object Storage → Manage R2 API Tokens → Create API token**.
2. Set **Permissions** to **Object Read & Write**.
3. Restrict **Apply to specific buckets only** to your ClickOnce bucket.
4. Copy and save:
   - **Account ID** (from the R2 overview page or token screen)
   - **Access Key ID**
   - **Secret Access Key**

## 4. Configure GitHub Repository Secrets

Open your GitHub repository → **Settings → Secrets and variables → Actions → New repository secret** and add these **5 required secrets**:

| Secret Name | Example Value | Notes |
|---|---|---|
| `R2_ACCOUNT_ID` | `0123456789abcdef0123456789abcdef` | Cloudflare Account ID |
| `R2_ACCESS_KEY_ID` | `your-r2-access-key-id` | From step 3 |
| `R2_SECRET_ACCESS_KEY` | `your-r2-secret-access-key` | From step 3 |
| `R2_BUCKET` | `mousetrail-releases` | Exact bucket name (3-63 lowercase chars) |
| `R2_PUBLIC_URL` | `https://mousetrail.xyu.net.au` | Root URL serving `MouseTrail.application` (include subfolder if using `R2_PREFIX`) |

Optional secret (or repository variable):

| Name | Example Value | Notes |
|---|---|---|
| `R2_PREFIX` | `install` | Optional key prefix inside the bucket (if set, include `/install` at the end of `R2_PUBLIC_URL`) |

## 5. Run the automated GitHub Actions release

1. Open **Actions → Build and Release MouseTrail → Run workflow**.
2. Enter:
   - **version**: a four-part ClickOnce version (for example, `2.0.0.0`, or `2.0.0.1` for an update)
   - **tag**: GitHub release tag (for example, `v2.0.0-preview` or `v2.0.1-preview`)
   - **prerelease**: checked for preview releases
3. The workflow will automatically:
   - Build the Windows x64 executable and run the Pester validation suite
   - Keep `MouseTrail-IIS.zip` portable (no hardcoded `-PublicUrl`) for local IIS sites
   - Publish an R2-anchored ClickOnce site (`deploy/site-r2`) with `-PublicUrl "$R2_PUBLIC_URL"`
   - Upload `.deploy` files first, `.manifest` files second, `index.html` third, and `MouseTrail.application` **last**
   - Verify `https://<your-r2-domain>/MouseTrail.application` returns HTTP `200`, `application/x-ms-application`, and the new version
   - Include a direct **Install MouseTrail for Windows (ClickOnce)** link in the GitHub Release notes

## 6. Manual upload from Windows PowerShell (optional)

You can also publish and upload directly from Windows PowerShell 5.1 without
installing `wrangler` or `rclone`:

```powershell
# 1. Build the executable once (if deploy\payload is not already built)
dotnet publish .\src\MouseTrail\MouseTrail.csproj -c Release -r win-x64 --self-contained true -p:Version=2.0.0.0 -o .\deploy\payload

# 2. Publish ClickOnce manifests anchored to your R2 HTTPS URL
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\Publish-MouseTrail.ps1 `
  -Version 2.0.0.0 `
  -PayloadPath .\deploy\payload `
  -OutputPath .\deploy\site-r2 `
  -PublicUrl "https://mousetrail.xyu.net.au"

# 3. Upload to Cloudflare R2 (add -WhatIf first to preview)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\Upload-MouseTrailR2.ps1 `
  -SitePath .\deploy\site-r2 `
  -AccountId "<YOUR_ACCOUNT_ID>" `
  -Bucket "mousetrail-releases" `
  -AccessKeyId "<YOUR_ACCESS_KEY_ID>" `
  -SecretAccessKey "<YOUR_SECRET_ACCESS_KEY>"
```

## Updating the Web HUD download link

Once your R2 custom domain is live, you can point the **Windows App** button and
footer link in `web/public/index.html` (on `https://mousedistance.cloud.run`) to
your R2 install page URL instead of the GitHub Releases page, rebuild
`web/mousetrail-google-sites-embed.html`, and redeploy Cloud Run.

## Preview signing note

Hosting over Cloudflare R2 gives clients a browser-trusted HTTPS certificate,
but ClickOnce trust prompts still depend on whether the manifests are signed
with a code-signing certificate (`-SigningCertificateThumbprint`).
