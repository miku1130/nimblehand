# No microphone, real windows or input events in this test.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\desktop\assist.ps1')

function Expect-Error($code, $prefix) {
  try { & $code } catch {
    if ($_.Exception.Message.StartsWith($prefix)) { return }
    throw
  }
  throw "expected $prefix"
}

foreach ($case in @(
  @('请帮我标出 设置', 'mark', '设置'), @('click On Hold', 'click', 'On Hold'),
  @('点击保存！', 'click', '保存！'), @('Please highlight Save', 'mark', 'Save')
)) {
  $intent = ConvertTo-AssistIntent $case[0]
  if ($intent.gesture -ne $case[1] -or $intent.label -cne $case[2]) { throw $case[0] }
}
foreach ($stop in '取消','停下','please stop now','never mind') {
  if ((Invoke-Assist @{ text = $stop }).status -ne 'cancelled') { throw $stop }
}
foreach ($bad in '点击','please click','open Notepad',"click Save`nclick Print") {
  Expect-Error { ConvertTo-AssistIntent $bad } 'invalid-command'
}
foreach ($label in '确认付款','Delete_All','Send消息','signIn','payNow') {
  if (-not (Test-AssistSensitive $label)) { throw $label }
}
if (Test-AssistSensitive 'Save') { throw 'unexpected sensitive label' }
$button = @{ label = 'Save'; role = 'Button'; runtime = '1:3'; rect = [Drawing.Rectangle]::new(10,20,50,30) }
if ((Resolve-AssistTarget @($button) 'save').runtime -ne '1:3') { throw 'exact match' }
Expect-Error { Resolve-AssistTarget @($button) 'Sav' } 'target-not-found'
Expect-Error { Resolve-AssistTarget @($button,$button) 'Save' } 'target-ambiguous'
Assert-AssistUnchanged $button $button.Clone()
foreach ($key in 'label','role','runtime','rect','id') {
  $changed = $button.Clone()
  $changed[$key] = $null
  if ($key -eq 'id') { $changed.id = 'replacement' }
  Expect-Error { Assert-AssistUnchanged $button $changed } 'target-changed'
}
