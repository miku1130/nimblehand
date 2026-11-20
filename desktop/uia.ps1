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

$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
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

function Invoke-Element($el, $hwnd) {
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

    'click' {
      $root = Get-WindowByHwnd $request.hwnd
      $el = Get-ElementByPath $root $request.path
      $result.via = Invoke-Element $el $request.hwnd
    }

    'set' {
      $root = Get-WindowByHwnd $request.hwnd
      $el = Get-ElementByPath $root $request.path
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
      # Detect the Chromium "allow remote debugging?" bubble.
      # Detection only: clicking a security prompt is the user's call, never ours.
      $found = 0
      $browsers = @('Chrome_WidgetWin_1')
      function Scan-Consent {
        param($el, [int]$depth)
        if ($depth -gt 8 -or $found -ge 1) { return }
        try { $kids = $Walker.GetFirstChild($el) } catch { return }
        while ($kids -ne $null) {
          try {
            if ($kids.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
                ($kids.Current.Name -eq '允许' -or $kids.Current.Name -eq 'Allow')) {
              $ctx = ''
              $p = $kids
              for ($i = 0; $i -lt 4; $i++) {
                try { $p = $Walker.GetParent($p) } catch { break }
                if ($p -eq $null) { break }
                $ctx += [string]$p.Current.Name
              }
              if ($ctx -match '远程调试' -or $ctx -match 'remote debugging') { $script:found = 1; return }
            }
          } catch { }
          Scan-Consent $kids ($depth + 1)
          try { $kids = $Walker.GetNextSibling($kids) } catch { break }
        }
      }
      foreach ($w in $AE::RootElement.FindAll(
        [System.Windows.Automation.TreeScope]::Children,
        [System.Windows.Automation.Condition]::TrueCondition)) {
        if ($browsers -notcontains $w.Current.ClassName) { continue }
        Scan-Consent $w 0
        if ($found -ge 1) { break }
      }
      $result.awaiting = ($found -ge 1)
    }

    default { throw "unknown-action:$action" }
  }
} catch {
  $result.ok = $false
  $result.error = $_.Exception.Message
}

Write-Result $result
