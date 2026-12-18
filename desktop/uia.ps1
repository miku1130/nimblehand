# Nimblehand desktop channel: built on the .NET UI Automation assemblies that ship with Windows.
# No third-party dependency. The file is intentionally ASCII-only: Windows PowerShell 5.1
# reads scripts as ANSI unless they carry a BOM, and non-ASCII comments can break parsing.
#
# Protocol: one JSON request on stdin, one JSON result on stdout.
# Passing the request through stdin avoids quoting and CJK escaping problems on the command line.

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# Without DPI awareness, UIA reports logical coordinates while SetCursorPos takes physical ones,
# so clicks land in the wrong place on scaled displays.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class NhNative {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint cButtons, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
[NhNative]::SetProcessDPIAware() | Out-Null

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$AE = [System.Windows.Automation.AutomationElement]
$Walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker

# Redirected stdin is decoded with the console code page by default on PowerShell 5.1,
# which mangles CJK control names arriving as UTF-8 JSON. Read the raw stream instead.
$stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [System.Text.Encoding]::UTF8)
$request = $stdin.ReadToEnd() | ConvertFrom-Json
$stdin.Dispose()
$action = $request.action

function Write-Result($obj) {
  [Console]::Out.Write(($obj | ConvertTo-Json -Depth 10 -Compress))
}

function Get-Role($el) {
  return ($el.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '')
}

function Get-Value($el) {
  try {
    $p = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p)) {
      return $p.Current.Value
    }
  } catch { }
  return ''
}

# A path is the sequence of ControlView sibling indexes below the window root.
# Unlike a runtime id, it survives a re-enumeration, so refs stay usable between commands.
function Get-ElementByPath($root, $path) {
  if ([string]::IsNullOrWhiteSpace($path)) { return $root }
  $el = $root
  foreach ($segment in ($path -split '/')) {
    $index = [int]$segment
    $child = $Walker.GetFirstChild($el)
    $i = 0
    while ($child -ne $null -and $i -lt $index) {
      $child = $Walker.GetNextSibling($child)
      $i++
    }
    if ($child -eq $null) { throw "path-broken:$path" }
    $el = $child
  }
  return $el
}

function Get-WindowByHwnd($hwnd) {
  if (-not $hwnd -or [int64]$hwnd -eq 0) { return $AE::RootElement }
  $intPtr = [IntPtr][int64]$hwnd
  $el = $AE::FromHandle($intPtr)
  if ($el -eq $null) { throw "window-not-found:$hwnd" }
  return $el
}

# A path is only stable while the tree is. Calculator clears its history panel on
# "Clear", which shifts every sibling index below it and breaks every later ref.
# So when a path no longer resolves, fall back to the element's identity: role + name.
# Ambiguity is refused rather than guessed - clicking the wrong control is worse than
# asking for a fresh snapshot.
function Find-ByRoleName($root, [string]$role, [string]$name, [int]$limit = 3000) {
  if ([string]::IsNullOrWhiteSpace($role) -or [string]::IsNullOrWhiteSpace($name)) { return $null }
  $matches = New-Object System.Collections.ArrayList
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue($root)
  $seen = 0
  while ($queue.Count -gt 0 -and $seen -lt $limit) {
    $node = $queue.Dequeue()
    $seen++
    if (-not [object]::ReferenceEquals($node, $root)) {
      if ((Get-Role $node) -eq $role -and $node.Current.Name -eq $name) {
        $null = $matches.Add($node)
        if ($matches.Count -gt 1) { return $null }
      }
    }
    $child = $Walker.GetFirstChild($node)
    while ($child -ne $null) {
      $queue.Enqueue($child)
      $child = $Walker.GetNextSibling($child)
    }
  }
  if ($matches.Count -eq 1) { return $matches[0] }
  return $null
}

# Resolve a path, but only trust it if the element is still the one the ref meant.
# A path can resolve to a *different* control after a layout shift, and clicking that
# silently is far worse than failing loudly - so identity is verified, not assumed.
function Get-ElementByPathOrName($root, [string]$path, [string]$role, [string]$name) {
  $hasIdentity = (-not [string]::IsNullOrWhiteSpace($role)) -and (-not [string]::IsNullOrWhiteSpace($name))
  try {
    $el = Get-ElementByPath $root $path
    if (-not $hasIdentity) { return $el }
    if ((Get-Role $el) -eq $role -and $el.Current.Name -eq $name) { return $el }
  } catch { }
  if ($hasIdentity) {
    $found = Find-ByRoleName $root $role $name
    if ($found -ne $null) { return $found }
  }
  throw 'ref-stale:控件已不在原位置，重新运行 desktop snap'
}

function Invoke-Element($el, $hwnd, [switch]$PatternOnly) {
  $pattern = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
    $pattern.Invoke()
    return 'invoke'
  }
  $pattern = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
    $pattern.Toggle()
    return 'toggle'
  }
  $pattern = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
    $pattern.Select()
    return 'select'
  }

  if ($PatternOnly) {
    throw 'no-action-pattern: use desktop assist --ocr to select visible text'
  }

  # No action pattern: fall back to a real mouse click at the element centre.
  if ($hwnd -and [int64]$hwnd -ne 0) {
    $handle = [IntPtr][int64]$hwnd
    if ([NhNative]::IsIconic($handle)) { [NhNative]::ShowWindow($handle, 9) | Out-Null }
    [NhNative]::SetForegroundWindow($handle) | Out-Null
    Start-Sleep -Milliseconds 120
  }
  $rect = $el.Current.BoundingRectangle
  if ($rect.IsEmpty) { throw 'element-has-no-clickable-point' }
  $x = [int]($rect.X + $rect.Width / 2)
  $y = [int]($rect.Y + $rect.Height / 2)
  [NhNative]::SetCursorPos($x, $y) | Out-Null
  Start-Sleep -Milliseconds 40
  [NhNative]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 30
  [NhNative]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  return 'mouse'
}

function ConvertTo-SendKeys($text) {
  # SendKeys treats + ^ % ~ ( ) { } [ ] as control characters and needs them escaped.
  $escaped = ''
  foreach ($ch in $text.ToCharArray()) {
    if ('+^%~(){}[]'.Contains([string]$ch)) { $escaped += '{' + $ch + '}' }
    else { $escaped += $ch }
  }
  return $escaped
}

function ConvertTo-SendKeysCombo($combo) {
  $parts = $combo -split '\+'
  if ($parts.Count -lt 1) { return '' }
  $key = $parts[-1]
  $prefix = ''
  if ($parts.Count -gt 1) {
    foreach ($p in $parts[0..($parts.Count - 2)]) {
      switch -Regex ($p.Trim().ToLower()) {
        '^ctrl$|^control$' { $prefix += '^' }
        '^alt$' { $prefix += '%' }
        '^shift$' { $prefix += '+' }
        default { }
      }
    }
  }
  $named = @{
    'enter' = '{ENTER}'; 'return' = '{ENTER}'; 'tab' = '{TAB}'; 'esc' = '{ESC}'; 'escape' = '{ESC}'
    'backspace' = '{BACKSPACE}'; 'delete' = '{DELETE}'; 'space' = ' '
    'up' = '{UP}'; 'down' = '{DOWN}'; 'left' = '{LEFT}'; 'right' = '{RIGHT}'
    'home' = '{HOME}'; 'end' = '{END}'; 'pageup' = '{PGUP}'; 'pagedown' = '{PGDN}'
    'f1' = '{F1}'; 'f2' = '{F2}'; 'f3' = '{F3}'; 'f4' = '{F4}'; 'f5' = '{F5}'; 'f6' = '{F6}'
    'f7' = '{F7}'; 'f8' = '{F8}'; 'f9' = '{F9}'; 'f10' = '{F10}'; 'f11' = '{F11}'; 'f12' = '{F12}'
  }
  $lower = $key.Trim().ToLower()
  if ($named.ContainsKey($lower)) { return $prefix + $named[$lower] }
  if ($key.Length -eq 1) { return $prefix + (ConvertTo-SendKeys $key) }
  return $prefix + $key
}

$result = [ordered]@{ ok = $true; action = $action }

try {
  switch ($action) {
    'windows' {
      $list = @()
      $children = $AE::RootElement.FindAll(
        [System.Windows.Automation.TreeScope]::Children,
        [System.Windows.Automation.Condition]::TrueCondition)
      foreach ($el in $children) {
        $name = $el.Current.Name
        $hwnd = $el.Current.NativeWindowHandle
        if (-not $name -or $hwnd -eq 0) { continue }
        $list += [ordered]@{
          hwnd = [int64]$hwnd
          title = $name
          role = (Get-Role $el)
          class = $el.Current.ClassName
          pid = $el.Current.ProcessId
          offscreen = $el.Current.IsOffscreen
        }
      }
      $result.windows = @($list)
    }

    'tree' {
      $root = Get-WindowByHwnd $request.hwnd
      $maxDepth = if ($request.depth) { [int]$request.depth } else { 10 }
      $maxNodes = if ($request.max) { [int]$request.max } else { 800 }
      $nodes = New-Object System.Collections.ArrayList
      $script:truncated = $false

      function Add-Node {
        param($node, [string]$path, [int]$depth)
        if ($nodes.Count -ge $maxNodes) { $script:truncated = $true; return }
        $role = Get-Role $node
        $name = $node.Current.Name
        $offscreen = $node.Current.IsOffscreen

        # Skip output only, never recursion: unnamed containers often hold the real controls.
        $quietRoles = @('Pane', 'Custom', 'Group', 'ScrollBar', 'TitleBar', 'ToolBar')
        $emit = (-not [string]::IsNullOrWhiteSpace($name)) -or ($quietRoles -notcontains $role)
        if ($offscreen -and [string]::IsNullOrWhiteSpace($name)) { $emit = $false }

        if ($emit) {
          $null = $nodes.Add([ordered]@{
            path = $path
            depth = $depth
            role = $role
            name = $name
            value = (Get-Value $node)
            enabled = $node.Current.IsEnabled
            offscreen = $offscreen
          })
        }

        if ($depth -ge $maxDepth) { return }
        $child = $Walker.GetFirstChild($node)
        $i = 0
        while ($child -ne $null -and $nodes.Count -lt $maxNodes) {
          $childPath = if ($path) { "$path/$i" } else { "$i" }
          Add-Node $child $childPath ($depth + 1)
          $child = $Walker.GetNextSibling($child)
          $i++
        }
      }

      Add-Node $root '' 0
      $result.nodes = @($nodes)
      $result.truncated = $script:truncated
      $result.window = @{
        hwnd = if ($request.hwnd) { [int64]$request.hwnd } else { 0 }
        title = $root.Current.Name
      }
    }

    'assist' {
      . (Join-Path $PSScriptRoot 'assist.ps1')
      $result = Invoke-Assist $request
    }

    'click' {
      $root = Get-WindowByHwnd $request.hwnd
      $el = Get-ElementByPathOrName $root $request.path $request.role $request.name
      $result.via = Invoke-Element $el $request.hwnd
    }

    'set' {
      $root = Get-WindowByHwnd $request.hwnd
      $el = Get-ElementByPathOrName $root $request.path $request.role $request.name
      $pattern = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
        $pattern.SetValue([string]$request.text)
        $result.via = 'value-pattern'
      } else {
        $el.SetFocus()
        Start-Sleep -Milliseconds 80
        [System.Windows.Forms.Clipboard]::SetText([string]$request.text)
        [System.Windows.Forms.SendKeys]::SendWait('^a')
        [System.Windows.Forms.SendKeys]::SendWait('^v')
        $result.via = 'clipboard-paste'
      }
    }

    'focus' {
      $root = Get-WindowByHwnd $request.hwnd
      $el = Get-ElementByPath $root $request.path
      $el.SetFocus()
      $result.via = 'focus'
    }

    'type' {
      $text = [string]$request.text
      $isAscii = $text -match '^[\x20-\x7E\r\n\t]*$'
      if ($isAscii) {
        [System.Windows.Forms.SendKeys]::SendWait((ConvertTo-SendKeys $text))
        $result.via = 'sendkeys'
      } else {
        # SendKeys cannot reliably deliver CJK; go through the clipboard.
        [System.Windows.Forms.Clipboard]::SetText($text)
        [System.Windows.Forms.SendKeys]::SendWait('^v')
        $result.via = 'clipboard-paste'
      }
    }

    'key' {
      [System.Windows.Forms.SendKeys]::SendWait((ConvertTo-SendKeysCombo ([string]$request.combo)))
      $result.via = 'sendkeys'
    }

    'launch' {
      $target = [string]$request.target

      # Record existing windows so a newly appeared one can be identified afterwards.
      $before = @{}
      foreach ($w in $AE::RootElement.FindAll(
        [System.Windows.Automation.TreeScope]::Children,
        [System.Windows.Automation.Condition]::TrueCondition)) {
        $before[[int64]$w.Current.NativeWindowHandle] = $true
      }

      # Three ways to resolve a target, most specific first. Store apps (Notepad, Calculator)
      # only launch through the shell verb, which is what `cmd /c start` invokes.
      if (Test-Path -LiteralPath $target) {
        Start-Process -FilePath $target | Out-Null
        $result.via = 'path'
      } else {
        $shortcut = Get-ChildItem -Path "$env:APPDATA\Microsoft\Windows\Start Menu\Programs" -Recurse -Filter "*.lnk" -ErrorAction SilentlyContinue |
          Where-Object { $_.BaseName -ieq $target } | Select-Object -First 1
        if ($shortcut) {
          Start-Process -FilePath $shortcut.FullName | Out-Null
          $result.via = 'shortcut'
        } else {
          $null = & cmd.exe /c start '' $target 2>&1
          $result.via = 'shell'
        }
      }

      # Poll for the new window: an explicit handle is not reliable for UWP shells.
      $deadline = (Get-Date).AddSeconds(10)
      $found = $null
      while ((Get-Date) -lt $deadline -and $found -eq $null) {
        Start-Sleep -Milliseconds 300
        foreach ($w in $AE::RootElement.FindAll(
          [System.Windows.Automation.TreeScope]::Children,
          [System.Windows.Automation.Condition]::TrueCondition)) {
          $handle = [int64]$w.Current.NativeWindowHandle
          $name = $w.Current.Name
          if ($handle -eq 0 -or $before.ContainsKey($handle)) { continue }
          if ([string]::IsNullOrWhiteSpace($name)) { continue }
          $found = $w
          break
        }
      }

      if ($found -ne $null) {
        $result.hwnd = [int64]$found.Current.NativeWindowHandle
        $result.title = $found.Current.Name
        $result.pid = $found.Current.ProcessId
      } else {
        $result.hwnd = 0
        $result.title = ''
        $result.pid = 0
      }
    }

    'shot' {
      $root = Get-WindowByHwnd $request.hwnd
      $handle = if ($request.hwnd) { [IntPtr][int64]$request.hwnd } else { [IntPtr]::Zero }
      if ($handle -ne [IntPtr]::Zero) {
        if ([NhNative]::IsIconic($handle)) { [NhNative]::ShowWindow($handle, 9) | Out-Null }
        [NhNative]::SetForegroundWindow($handle) | Out-Null
        Start-Sleep -Milliseconds 200
      }
      $rect = $root.Current.BoundingRectangle
      if ($rect.IsEmpty) { throw 'window-has-no-bounds' }
      $width = [int]$rect.Width
      $height = [int]$rect.Height
      $bmp = New-Object System.Drawing.Bitmap $width, $height
      $graphics = [System.Drawing.Graphics]::FromImage($bmp)
      $graphics.CopyFromScreen([int]$rect.X, [int]$rect.Y, 0, 0, $bmp.Size)
      $bmp.Save([string]$request.out, [System.Drawing.Imaging.ImageFormat]::Png)
      $graphics.Dispose()
      $bmp.Dispose()
      $result.out = [string]$request.out
      $result.width = $width
      $result.height = $height
    }

    'consent' {
      # Locate the Chromium "allow remote debugging?" bubble.
      #
      # Matching is deliberately narrow: a BUTTON whose name is exactly Allow/允许,
      # whose ancestor chain mentions remote debugging, and only inside a browser window.
      # Nothing else is ever clicked -- a generic Allow button on some other dialog
      # must never be reachable through this action.
      $script:hit = $null

      # 收集一棵子树里的所有按钮，再用祖先上下文过滤。
      # 不用递归 + try/catch 混写，PowerShell 5.1 对那种嵌套很敏感。
      function Get-Buttons {
        param($root, [int]$maxDepth)
        $out = New-Object System.Collections.ArrayList
        $queue = New-Object System.Collections.ArrayList
        $null = $queue.Add(@($root, 0))
        while ($queue.Count -gt 0) {
          $item = $queue[0]
          $queue.RemoveAt(0)
          $node = $item[0]
          $depth = $item[1]
          if ($depth -gt $maxDepth) { continue }
          if ($node.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button) {
            $null = $out.Add($node)
          }
          $child = $Walker.GetFirstChild($node)
          while ($child -ne $null) {
            $null = $queue.Add(@($child, ($depth + 1)))
            $child = $Walker.GetNextSibling($child)
          }
        }
        return $out
      }

      function Test-ConsentButton {
        param($button)
        $name = $button.Current.Name
        if (-not ($name -eq '允许' -or $name -eq 'Allow' -or $name -eq '允許' -or $name -eq 'OK')) {
          return $false
        }
        # 往上 5 层拼上下文，只有出现「远程调试」才算数
        $ctx = ''
        $p = $button
        for ($i = 0; $i -lt 5; $i++) {
          $p = $Walker.GetParent($p)
          if ($p -eq $null) { break }
          $ctx += [string]$p.Current.Name
          $ctx += [string]$p.Current.HelpText
        }
        return ($ctx -match '远程调试|remote debugging|Remote debugging|Remote Debugging')
      }

      # 按进程名判断而不是按窗口 class：Chromium 的授权气泡是独立顶层窗口，
      # class 可能是 Chrome_WidgetWin_0 / _1 / _13 等，写死白名单会漏掉气泡本身，
      # 于是「弹窗明明在，就是不自动点」。进程名才是稳定的归属依据。
      $isBrowserPid = {
        param($procId)
        try {
          $p = Get-Process -Id $procId -ErrorAction Stop
          return ($p.ProcessName -eq 'msedge' -or $p.ProcessName -eq 'chrome' -or
                  $p.ProcessName -eq 'chromium' -or $p.ProcessName -eq 'brave')
        } catch { return $false }
      }

      # 先扫浏览器主窗口，再兜底扫所有窗口：气泡若挂在独立窗口上，也能被找到。
      # 不过滤 IsOffscreen：气泡在 UIA 里偶尔会被标成不可见，滤掉就等于永远等不到
      $windows = @($AE::RootElement.FindAll(
        [System.Windows.Automation.TreeScope]::Children,
        [System.Windows.Automation.Condition]::TrueCondition))

      foreach ($w in $windows) {
        if (-not (& $isBrowserPid $w.Current.ProcessId)) { continue }
        foreach ($btn in (Get-Buttons $w 12)) {
          if (Test-ConsentButton $btn) { $script:hit = $btn; break }
        }
        if ($script:hit -ne $null) { break }
      }

      $result.awaiting = ($script:hit -ne $null)

      # 只有当调用方明确要求时才点击。默认只报告。
      if ($script:hit -ne $null -and $request.click -eq $true) {
        $via = Invoke-Element $script:hit 0
        $result.clicked = $true
        $result.via = $via
      } else {
        $result.clicked = $false
      }
    }

    default { throw "unknown-action:$action" }
  }
} catch {
  $result.ok = $false
  $result.error = $_.Exception.Message
}

Write-Result $result
