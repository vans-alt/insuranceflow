# End-to-end happy path for Windows PowerShell (5.1+) — no bash, curl or jq needed.
#   register → quote → buy → invoice → pay → ACTIVE → claim → fraud score → admin approve → payout → PAID
# Run:  powershell -ExecutionPolicy Bypass -File scripts\smoke-test.ps1
param(
  [string]$Api = "http://localhost:8080/api",
  [string]$AdminEmail = "admin@insureflow.io",
  [string]$AdminPassword = "Admin@12345"
)
$ErrorActionPreference = "Stop"

function Say($msg) { Write-Host "`n> $msg" -ForegroundColor Cyan }

function Call($Method, $Path, $Token = $null, $Body = $null, $Headers = @{}) {
  $h = @{}
  foreach ($k in $Headers.Keys) { $h[$k] = $Headers[$k] }
  if ($Token) { $h["Authorization"] = "Bearer $Token" }
  $params = @{ Method = $Method; Uri = "$Api$Path"; Headers = $h; ContentType = "application/json" }
  if ($null -ne $Body) { $params.Body = ($Body | ConvertTo-Json -Depth 10) }
  try { return Invoke-RestMethod @params }
  catch { throw "$Method $Path failed: $($_.Exception.Message) $($_.ErrorDetails.Message)" }
}

function WaitFor($Desc, [scriptblock]$Check) {
  for ($i = 0; $i -lt 30; $i++) {
    try { if (& $Check) { return } } catch { }
    Start-Sleep -Seconds 1
  }
  throw "Timed out waiting for: $Desc"
}

$email = "smoke+$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())@example.com"

Say "Gateway health"
(Call GET "/health").services | ForEach-Object { "{0,-22} {1}" -f $_.route, $_.status } | Write-Host

Say "Register $email"
$token = (Call POST "/auth/register" -Body @{ fullName = "Smoke Tester"; email = $email; password = "Smoke@1234" }).accessToken

Say "Profile + KYC (KYC must be VERIFIED before buying)"
Call PUT "/customers/me" $token @{ dob = "1994-05-10"; phone = "9876501234"; gender = "FEMALE"; address = @{ line1 = "1 FC Road"; city = "Pune"; state = "MH"; postalCode = "411004" } } | Out-Null
$pan = "ABCPT{0:D4}{1}" -f (Get-Random -Maximum 10000), [char](Get-Random -Minimum 65 -Maximum 91)
Call POST "/customers/me/kyc" $token @{ documentType = "PAN"; documentNumber = $pan } | Out-Null
$admin = (Call POST "/auth/login" -Body @{ email = $AdminEmail; password = $AdminPassword }).accessToken
$customerId = (Call GET "/customers/me" $token).id
Start-Sleep -Seconds 2
Call PATCH "/customers/$customerId/kyc" $admin @{ status = "VERIFIED"; note = "Smoke test: verified by officer" } | Out-Null
Write-Host "KYC verified"

Say "Quote HEALTH 5L / 1y / age 30"
$quote = Call POST "/quotes" $token @{ productCode = "HEALTH"; sumInsured = 500000; termMonths = 12; applicant = @{ age = 30 } }
Write-Host "quote $($quote.id)  premium $($quote.premium.totalPremium)"

Say "Buy policy"
$policyId = (Call POST "/policies" $token @{ quoteId = $quote.id }).id
Write-Host "policy $policyId"

Say "Wait for invoice (policy.created -> payment-service)"
WaitFor "invoice" { $script:invoices = @(Call GET "/payments/invoices" $token | Where-Object { $_.id }); $script:invoices.Count -gt 0 }
$invoiceId = $script:invoices[0].id

Say "Pay invoice (UPI, idempotent)"
$tx = Call POST "/payments/invoices/$invoiceId/pay" $token @{ method = "UPI" } @{ "Idempotency-Key" = "smoke-$invoiceId" }
Write-Host "transaction $($tx.id) $($tx.status)"

Say "Wait for ACTIVE (payment.completed -> policy-service)"
WaitFor "policy ACTIVE" { (Call GET "/policies/$policyId" $token).status -eq "ACTIVE" }

Say "Wait for policy schedule PDF (policy.activated -> document-service -> Azure Blob)"
WaitFor "schedule document" { $script:docs = Call GET "/documents?policyId=$policyId&docType=POLICY_SCHEDULE" $token; $script:docs.items.Count -gt 0 }
$docId = $script:docs.items[0].id
$pdfPath = Join-Path $env:TEMP "insureflow-schedule.pdf"
Invoke-WebRequest -Uri "$Api/documents/$docId/download" -Headers @{ Authorization = "Bearer $token" } -OutFile $pdfPath -UseBasicParsing
$head = [System.Text.Encoding]::ASCII.GetString([System.IO.File]::ReadAllBytes($pdfPath)[0..4])
if ($head -ne "%PDF-") { throw "downloaded schedule is not a PDF" }
Write-Host "schedule PDF OK -> $pdfPath"
(Call GET "/documents?docType=POLICY_WORDING" $token).items | ForEach-Object { Write-Host " public wording: $($_.title) v$($_.version)" }

Say "File claim"
$today = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd")   # services use UTC dates
$claimId = (Call POST "/claims" $token @{
    policyId = $policyId; claimType = "HOSPITALISATION"; amount = 45000; incidentDate = $today
    description = "Admitted for dengue fever, 4 days in general ward" }).id
Write-Host "claim $claimId"

Say "Admin login"
$admin = (Call POST "/auth/login" -Body @{ email = $AdminEmail; password = $AdminPassword }).accessToken

Say "Wait for fraud score (claim.filed -> fraud-service -> fraud.scored -> claims)"
WaitFor "claim UNDER_REVIEW" { (Call GET "/claims/$claimId" $admin).status -eq "UNDER_REVIEW" }
$fraud = Call GET "/fraud/claims/$claimId" $admin
Write-Host "fraud score $($fraud.fraudScore) ($($fraud.riskBand)) flags: $($fraud.fraudFlags -join ', ')"

Say "Approve claim"
$decided = Call POST "/claims/$claimId/decision" $admin @{ decision = "APPROVED"; note = "Hospital bills verified." }
Write-Host "status $($decided.status) approved $($decided.approvedAmount)"

Say "Wait for PAID (claim.approved -> payout -> payout.completed -> claims)"
WaitFor "claim PAID" { (Call GET "/claims/$claimId" $token).status -eq "PAID" }

Say "Claim decision letter PDF (claim.approved -> document-service)"
WaitFor "decision letter" { (Call GET "/documents?claimId=$claimId" $token).items.Count -gt 0 }

Say "Customer notifications"
(Call GET "/notifications" $token).items | ForEach-Object { Write-Host " - $($_.subject)" }

Write-Host "`nSmoke test passed" -ForegroundColor Green
