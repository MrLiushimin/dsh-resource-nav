# 推 GitHub 用的小工具 —— 本机直连 github.com:443 会失败，必须走本地代理。
#
# 为什么不写进 git 全局配置：那会影响这台机器上所有仓库，而有些仓库
# （比如内网 Gitea）走代理反而更慢或直接不通。所以只在这一次 push 里带上。
#
# 用法：
#   .\release\push-github.ps1                # 推 main
#   .\release\push-github.ps1 -Branch dev    # 推别的分支
#   .\release\push-github.ps1 -Port 7897     # 代理端口不是默认的 7890
param(
  [string]$Remote = 'github',
  [string]$Branch = 'main',
  [int]$Port = 7890
)

$ErrorActionPreference = 'Stop'

# 从仓库根跑，避免被当前目录带偏
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
  # 先找出本机哪个代理端口真在听：常见的是 7890（Clash）与 1080/10809，
  # 但用户的代理软件可能只开了某一个，所以按顺序探到第一个通的就用。
  $candidates = @($Port, 7890, 7897, 10809, 1080) | Select-Object -Unique
  $live = $null
  foreach ($p in $candidates) {
    $ok = Test-NetConnection -ComputerName '127.0.0.1' -Port $p -InformationLevel Quiet -WarningAction SilentlyContinue
    if ($ok) { $live = $p; break }
  }

  if (-not $live) {
    Write-Host "没有探测到本地代理端口（试过 $($candidates -join ', ')）；改为直连。" -ForegroundColor Yellow
    git push $Remote $Branch
    exit $LASTEXITCODE
  }

  $proxy = "http://127.0.0.1:$live"
  Write-Host "用代理 $proxy 推 $Remote/$Branch …" -ForegroundColor Cyan
  # -c 是单次生效，不写进任何配置文件
  git -c "http.proxy=$proxy" -c "https.proxy=$proxy" push $Remote $Branch
  $code = $LASTEXITCODE

  if ($code -eq 0) {
    Write-Host "✔ 推送成功" -ForegroundColor Green
  } else {
    Write-Host "✘ 推送失败（exit $code）。若报 401/403，是凭据问题而不是网络问题。" -ForegroundColor Red
  }
  exit $code
} finally {
  Pop-Location
}
