# Windows PowerShell 5.1: keep the UTF-8 BOM. Loaded only for desktop assist.

# Adapted for bounded Windows commands from Valen-Team/open-skydive 08a2cd6
# (desktop/voice-intent.mjs, Apache-2.0) and walidboulanouar/freefall 8fc22dd
# (audio/utterance.py and clients/windows/src/uia.rs, MIT). See LICENSE.

function ConvertTo-AssistIntent([string]$text) {
  if ($text.Length -gt 140 -or $text -match '[\p{C}\p{Zl}\p{Zp}]') { throw 'invalid-command' }
  # 保留目标原名：On Hold 和 Hold、保存！和保存可能同时存在。
  $phrase = $text.Trim() -replace '^(?:请 *(?:帮我 *)?|帮我 *|please )', ''
  if ($phrase -match '^(?:停|停止|停下|别动|取消|stop(?: it| now| that)?|cancel(?: that| it)?|abort|halt|never ?mind|freeze)$') {
    return @{ gesture = 'cancel' }
  }
  if ($phrase -notmatch '^(点击|单击|点一下|圈出|指出|标注|标出|click |circle |mark |highlight |point to )(.+)$') {
    throw 'invalid-command: 例如「点击 保存」或「标出 设置」'
  }
  $verb = $Matches[1]
  $label = $Matches[2].Trim()
  if (-not $label -or $label.Length -gt 100) { throw 'invalid-label' }
  $gesture = if ($verb -match '^(?:点击|单击|点一下|click )') { 'click' } else { 'mark' }
  return @{ gesture = $gesture; label = $label }
}

function Test-AssistSensitive([string]$label) {
  $compact = $label -replace '[\s-]', ''
  if ($compact -match '密码|密钥|验证码|口令|令牌|私钥|隐私|机密|账号|账户|身份证|银行卡|信用卡|电话|手机号|邮箱|地址|登录|授权|允许|同意|确认|批准|提交|发送|转发|发布|分享|上传|下载|删除|移除|清空|重置|还原|退出|关闭|安装|执行|支付|付款|转账|汇款|下单|购买|订阅|充值|提现') { return $true }
  if ($compact -match 'password|passwd|passcode|token|apikey|secret|login|signin|checkout|payment') { return $true }
  $words = $label -creplace '([a-z])([A-Z])', '$1 $2' -replace '[^a-z]', ' '
  return $words -match '\b(?:key|pin|otp|secret|private|account|card|bank|address|phone|email|sign|log|authorize|approve|allow|accept|confirm|submit|send|forward|post|publish|share|upload|download|delete|remove|erase|clear|reset|quit|close|install|execute|pay|transfer|buy|purchase|subscribe|withdraw)\b'
}

Add-Type -ReferencedAssemblies System.Drawing,System.Windows.Forms -TypeDefinition @'
using System;
using System.Drawing;
using System.Windows.Forms;
using System.Runtime.InteropServices;
public class NhMark : Form {
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams {
    get { var cp = base.CreateParams; cp.ExStyle |= 0x08000020; return cp; }
  }
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  struct RECT { public int left, top, right, bottom; }
  public static Rectangle BoundsOf(IntPtr hwnd) {
    RECT r;
    if (!GetWindowRect(hwnd, out r)) throw new InvalidOperationException("window-not-found");
    return Rectangle.FromLTRB(r.left, r.top, r.right, r.bottom);
  }
  public static bool OwnsPoint(IntPtr hwnd, Point p) {
    return GetForegroundWindow() == hwnd && GetAncestor(WindowFromPoint(p), 2) == hwnd;
  }
}
'@

function Get-AssistControls($root) {
  $conditions = foreach ($role in 'Button','CheckBox','RadioButton','Hyperlink','MenuItem','TabItem','ListItem','TreeItem','ComboBox','Edit') {
    [System.Windows.Automation.PropertyCondition]::new($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::$role)
  }
  $filter = [System.Windows.Automation.OrCondition]::new([System.Windows.Automation.Condition[]]$conditions)
  $controls = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $filter)
  foreach ($el in $controls) {
    $c = $el.Current
    if ($c.ProcessId -ne $root.Current.ProcessId -or $c.IsOffscreen -or $c.IsPassword -or -not $c.IsEnabled) { continue }
    $r = $c.BoundingRectangle
    if ($r.IsEmpty -or $r.Width -lt 1 -or $r.Height -lt 1) { continue }
    $label = ([string]$c.Name).Trim()
    if (-not $label -or $label.Length -gt 100 -or $label -match '[\p{C}\p{Zl}\p{Zp}]') { continue }
    [pscustomobject]@{
      label = $label; rect = [Drawing.Rectangle]::new($r.X, $r.Y, $r.Width, $r.Height)
      element = $el; role = Get-Role $el; id = $c.AutomationId; runtime = $el.GetRuntimeId() -join ':'
    }
  }
}

function Get-AssistOcr([IntPtr]$handle, $bounds, [string]$lang) {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.SoftwareBitmap,Windows.Foundation,ContentType=WindowsRuntime]
  $language = [Windows.Globalization.Language,Windows.Foundation,ContentType=WindowsRuntime]::new($lang)
  $ocr = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
  if (-not $ocr) { throw "ocr-unavailable: 请安装 Windows $lang OCR 语言包" }
  $w = $bounds.Width; $h = $bounds.Height
  if ($w -lt 1 -or $h -lt 1 -or $w * $h -gt 20000000 -or [Math]::Max($w, $h) -gt [Windows.Media.Ocr.OcrEngine]::MaxImageDimension) {
    throw 'ocr-window-size: 请调整窗口大小'
  }
  # 只向选中的窗口请求画面；拒绝采集时不退回到截取桌面。
  $image = [Drawing.Bitmap]::new($w, $h)
  try {
    $graphics = [Drawing.Graphics]::FromImage($image)
    $dc = $graphics.GetHdc()
    try {
      if (-not [NhMark]::PrintWindow($handle, $dc, 2)) { throw 'window-capture-failed' }
    } finally { $graphics.ReleaseHdc($dc); $graphics.Dispose() }
    $data = $image.LockBits([Drawing.Rectangle]::new(0,0,$w,$h), 'ReadOnly', 'Format32bppArgb')
    try {
      $pixels = [byte[]]::new($data.Stride * $h)
      [Runtime.InteropServices.Marshal]::Copy($data.Scan0, $pixels, 0, $pixels.Length)
    } finally { $image.UnlockBits($data) }
  } finally { $image.Dispose() }
  $buffer = [Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::AsBuffer($pixels)
  $bitmap = [Windows.Graphics.Imaging.SoftwareBitmap]::CreateCopyFromBuffer($buffer, 'Bgra8', $w, $h, 'Ignore')
  try {
    $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
      $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1
    $task = $asTask.MakeGenericMethod([Windows.Media.Ocr.OcrResult]).Invoke($null, @($ocr.RecognizeAsync($bitmap)))
    $page = $task.GetAwaiter().GetResult()
    foreach ($line in $page.Lines) {
      $label = ($line.Text -replace '(?<=[㐀-鿿]) +(?=[㐀-鿿])', '').Trim()
      if (-not $label -or $label.Length -gt 100 -or $label -match '[\p{C}\p{Zl}\p{Zp}]') { continue }
      $rect = [Drawing.Rectangle]::Empty
      $words = foreach ($word in $line.Words) {
        $r = $word.BoundingRect
        $box = [Drawing.Rectangle]::new(($bounds.Left + $r.X), ($bounds.Top + $r.Y), $r.Width, $r.Height)
        $rect = if ($rect.IsEmpty) { $box } else { [Drawing.Rectangle]::Union($rect, $box) }
        $box
      }
      if (-not $rect.IsEmpty) { [pscustomobject]@{ label = $label; rect = $rect; words = @($words) } }
    }
  } finally { $bitmap.Dispose() }
}

function Resolve-AssistTarget($targets, [string]$label) {
  $found = @($targets | Where-Object { [string]::Equals($_.label, $label, 'OrdinalIgnoreCase') })
  if (-not $found.Count) { throw 'target-not-found: 没有同名的可见目标，请检查窗口和名称' }
  if ($found.Count -ne 1) { throw 'target-ambiguous: 有多个同名目标，请用 desktop snap 和控件引用区分' }
  return $found[0]
}

function Assert-AssistHit($handle, $point, $target) {
  if (-not [NhMark]::OwnsPoint($handle, $point)) { throw 'target-obscured' }
  if ($target.element) {
    # 顶层窗口相同不代表按钮没被同一应用的浮层挡住。
    $hit = $AE::FromPoint([Windows.Point]::new($point.X, $point.Y))
    while ($hit -and $hit.Current.NativeWindowHandle -ne $handle.ToInt64()) {
      if ([Windows.Automation.Automation]::Compare($hit, $target.element)) { return }
      $hit = $Walker.GetParent($hit)
    }
    throw 'target-obscured'
  }
  foreach ($word in $target.words) { if ($word.Contains($point)) { return } }
  throw 'ocr-unsafe-point: 文字中心位于空白区域，未点击'
}

function Show-AssistTarget($target, $windowTitle, $source, $preview) {
  $rect = $target.rect
  $mark = [NhMark]::new()
  $dialog = [Windows.Forms.Form]::new()
  $timer = [Windows.Forms.Timer]::new()
  try {
    $mark.FormBorderStyle = 'None'
    $mark.ShowInTaskbar = $false
    $mark.TopMost = $true
    $mark.StartPosition = 'Manual'
    $mark.Bounds = [Drawing.Rectangle]::Inflate($rect, 4, 4)
    $mark.BackColor = [Drawing.Color]::FromArgb(120, 68, 232)
    $mark.Region = [Drawing.Region]::new($mark.ClientRectangle)
    $mark.Region.Exclude([Drawing.Rectangle]::new(4, 4, $rect.Width, $rect.Height))
    $mark.Show()
    $mark.Refresh()
    if ($preview) { Start-Sleep -Milliseconds 1800; return $false }

    $dialog.Text = "Nimblehand · $source"
    $dialog.FormBorderStyle = 'FixedDialog'
    $dialog.MaximizeBox = $dialog.MinimizeBox = $false
    $dialog.TopMost = $true
    $dialog.StartPosition = 'Manual'
    $dialog.Font = [Drawing.Font]::new('Microsoft YaHei UI', 10)
    $dialog.ClientSize = [Drawing.Size]::new(380, 148)
    $area = [Windows.Forms.Screen]::FromRectangle($rect).WorkingArea
    $left = [Math]::Min([Math]::Max($rect.Left, $area.Left), $area.Right - $dialog.Width)
    $top = $rect.Bottom + 12
    if ($top + $dialog.Height -gt $area.Bottom) { $top = $rect.Top - 12 - $dialog.Height }
    $dialog.Location = [Drawing.Point]::new($left, [Math]::Max($area.Top, $top))
    $message = [Windows.Forms.Label]::new()
    $message.Bounds = [Drawing.Rectangle]::new(16, 12, 348, 82)
    $message.UseMnemonic = $false
    $message.AutoEllipsis = $true
    $message.Text = "点击「$($target.label)」？`n$windowTitle`nEsc 或 20 秒后取消"
    $cancel = [Windows.Forms.Button]::new()
    $cancel.Text = '取消'
    $cancel.Bounds = [Drawing.Rectangle]::new(168, 98, 92, 34)
    $cancel.DialogResult = 'Cancel'
    $ok = [Windows.Forms.Button]::new()
    $ok.Text = '点击'
    $ok.Bounds = [Drawing.Rectangle]::new(272, 98, 92, 34)
    $ok.DialogResult = 'OK'
    $dialog.Controls.AddRange(@($message, $cancel, $ok))
    $dialog.CancelButton = $dialog.AcceptButton = $cancel
    $dialog.ActiveControl = $cancel
    $dialog.Add_Deactivate({ if ($dialog.DialogResult -eq 'None') { $dialog.DialogResult = 'Cancel' } })
    $timer.Interval = 20000
    $timer.Add_Tick({ $dialog.DialogResult = 'Cancel' })
    $timer.Start()
    return $dialog.ShowDialog() -eq [Windows.Forms.DialogResult]::OK
  } finally { $timer.Dispose(); $dialog.Dispose(); $mark.Dispose() }
}

function Read-AssistSpeech($labels, [string]$lang, $waveStream) {
  Add-Type -AssemblyName System.Speech
  $info = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() |
    Where-Object { $_.Culture.Name -eq $lang } | Select-Object -First 1
  if (-not $info) { throw "speech-unavailable: 请安装 Windows $lang 语音识别包，或改用文字指令" }
  $engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new($info)
  try {
    # 只识别当前窗口的一条指令，不接受任意听写，也不把屏幕文字当命令执行。
    $names = @($labels | Sort-Object -Unique)
    if ($names.Count -gt 300) { throw 'speech-too-many-targets: 请用文字指令' }
    $commands = if ($lang -eq 'zh-CN') {
      '停'; '停止'; '停下'; '别动'; '取消'
      foreach ($name in $names) { "点击$name"; "标出$name" }
    } else {
      'stop'; 'cancel'; 'stop now'; 'never mind'
      foreach ($name in $names) { "click $name"; "mark $name" }
    }
    $choices = [System.Speech.Recognition.Choices]::new()
    foreach ($command in $commands) {
      $phrase = [System.Speech.Recognition.GrammarBuilder]::new()
      $phrase.Culture = $info.Culture
      $phrase.Append($command)
      $choice = [System.Speech.Recognition.GrammarBuilder]::new()
      $choice.Culture = $info.Culture
      $choice.Append([System.Speech.Recognition.SemanticResultValue]::new($phrase, $command))
      $choices.Add($choice)
    }
    $grammar = [System.Speech.Recognition.GrammarBuilder]::new()
    $grammar.Culture = $info.Culture
    $grammar.Append($choices)
    $engine.LoadGrammar([System.Speech.Recognition.Grammar]::new($grammar))
    if ($waveStream) {
      $engine.SetInputToWaveStream($waveStream)
    } else {
      $engine.SetInputToDefaultAudioDevice()
      [System.Media.SystemSounds]::Asterisk.Play()
    }
    $heard = $engine.Recognize([TimeSpan]::FromSeconds(8))
    if (-not $heard -or $heard.Confidence -lt 0.70 -or -not $heard.Semantics.Value) {
      throw 'speech-unclear: 没有听清指令，未点击。请重试或改用文字指令'
    }
    return [string]$heard.Semantics.Value
  } finally { $engine.Dispose() }
}

function Get-AssistTargets($request, $root, $bounds, $lang) {
  if ($request.ocr) { Get-AssistOcr ([IntPtr][long]$request.hwnd) $bounds $lang }
  else { Get-AssistControls $root }
}

function Assert-AssistUnchanged($before, $after) {
  if ($before.label -cne $after.label -or $before.rect -ne $after.rect -or
      $before.role -ne $after.role -or $before.id -cne $after.id -or $before.runtime -ne $after.runtime) {
    throw 'target-changed: 目标已变化，未点击'
  }
}

function Invoke-Assist($request) {
  $result = [ordered]@{ ok = $true; action = 'assist'; status = 'cancelled' }
  if (-not $request.voice) {
    $intent = ConvertTo-AssistIntent $request.text
    if ($intent.gesture -eq 'cancel') { return $result }
  }
  $lang = $request.lang
  if (-not $lang) { $lang = if ((Get-Culture).TwoLetterISOLanguageName -eq 'zh') { 'zh-CN' } else { 'en-US' } }
  $handle = [IntPtr][long]$request.hwnd
  if ([NhMark]::SetThreadDpiAwarenessContext([IntPtr](-4)) -eq [IntPtr]::Zero) { throw 'dpi-context-unavailable' }
  $root = Get-WindowByHwnd $request.hwnd
  if (-not $request.pid -or $root.Current.ProcessId -ne $request.pid -or [NhNative]::IsIconic($handle)) {
    throw 'window-changed: 请恢复窗口并重新运行 desktop use'
  }
  $start = (Get-Process -Id $request.pid).StartTime
  $title = $root.Current.Name
  [void][NhNative]::SetForegroundWindow($handle)
  Start-Sleep -Milliseconds 180
  if ([NhMark]::GetForegroundWindow() -ne $handle) { throw 'window-not-foreground: 请先将目标窗口置于前台' }
  $bounds = [NhMark]::BoundsOf($handle)
  $targets = @(Get-AssistTargets $request $root $bounds $lang)
  if (-not $targets.Count) { throw 'no-targets: 没有可用目标，无控件树时可尝试 --ocr' }
  if ($request.voice) {
    $intent = ConvertTo-AssistIntent (Read-AssistSpeech $targets.label $lang)
    if ($intent.gesture -eq 'cancel') { return $result }
  }
  $target = Resolve-AssistTarget $targets $intent.label
  $preview = $request.preview -or $intent.gesture -eq 'mark'
  if (-not $preview -and (Test-AssistSensitive $target.label)) { throw 'sensitive-target: 此操作仅允许标出，请手动完成' }
  $rect = $target.rect
  $point = [Drawing.Point]::new(($rect.Left + ($rect.Width -shr 1)), ($rect.Top + ($rect.Height -shr 1)))
  if (-not $bounds.Contains($point) -or -not [NhMark]::OwnsPoint($handle, $point)) { throw 'target-obscured' }
  if (-not $preview) { Assert-AssistHit $handle $point $target }
  $result.label = $target.label
  $result.source = if ($request.ocr) { 'OCR' } else { 'UIA' }
  $result.x = $point.X; $result.y = $point.Y
  if ($preview) { $result.status = 'preview' }
  if (-not (Show-AssistTarget $target $title $result.source $preview)) { return $result }
  if ($preview) { return $result }

  # 识别和人工确认期间窗口可能被换掉。重新定位，不沿用旧坐标猜测。
  $root = Get-WindowByHwnd $request.hwnd
  if ($root.Current.ProcessId -ne $request.pid -or (Get-Process -Id $request.pid).StartTime -ne $start -or
      $root.Current.Name -cne $title -or [NhMark]::BoundsOf($handle) -ne $bounds -or
      -not [NhMark]::OwnsPoint($handle, $point)) { throw 'window-changed: 未点击' }
  if ($request.ocr) {
    # 悬停可能展开菜单；先移鼠，再重新识别。
    if (-not [NhNative]::SetCursorPos($point.X, $point.Y)) { throw 'cursor-unavailable' }
    Start-Sleep -Milliseconds 120
  }
  $fresh = @(Get-AssistTargets $request $root $bounds $lang)
  $current = Resolve-AssistTarget $fresh $intent.label
  Assert-AssistUnchanged $target $current
  if ([NhMark]::BoundsOf($handle) -ne $bounds -or $root.Current.Name -cne $title) { throw 'window-changed' }
  Assert-AssistHit $handle $point $current
  if ($request.ocr) {
    if ([Windows.Forms.Cursor]::Position -ne $point) { throw 'cursor-moved' }
    [NhNative]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
    [NhNative]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
    $result.via = 'mouse'
  } else {
    $result.via = Invoke-Element $current.element $request.hwnd -PatternOnly
  }
  $result.status = 'clicked'
  return $result
}
