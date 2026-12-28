# Uses the finished combined app like a person: presses its buttons and reads its switches. Usage: switch.ps1 <folder with Veil.exe>
param([string]$App)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$ErrorActionPreference = 'Stop'
$A = [System.Windows.Automation.AutomationElement]; $T = [System.Windows.Automation.TreeScope]
$script:bad = 0
function Check($name, $ok, $extra = '') { if ($ok) { "ok    $name" } else { $script:bad++; "FAIL  $name  $extra" } }
function Wait-For([scriptblock]$f, $s = 25) { $end = (Get-Date).AddSeconds($s); while ((Get-Date) -lt $end) { try { $v = & $f; if ($v) { return $v } } catch {}; Start-Sleep -Milliseconds 250 }; $null }
function Engine($kind) { Get-Process Veil -ea 0 | Where-Object { $_.Path -eq "$App\$kind\Veil.exe" -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1 }
function Find($p, $name) { $c = New-Object System.Windows.Automation.PropertyCondition($A::NameProperty, $name); $A::FromHandle($p.MainWindowHandle).FindFirst($T::Descendants, $c) }
function Find-Like($p, $name) { $A::FromHandle($p.MainWindowHandle).FindAll($T::Descendants, [System.Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.Name -like $name -and $_.Current.ControlType.ProgrammaticName -match 'CheckBox|Button' } | Select-Object -First 1 }
function Press($p, $name) { $e = Wait-For { Find-Like $p $name }; if (!$e) { throw "not on screen: $name" }; $x = $null; if ($e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$x)) { $x.Invoke() } else { $e.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand() }; Start-Sleep -Milliseconds 500 }
function Camera($p) { $e = Wait-For { Find-Like $p 'Block camera*' }; $e.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern) }
function Count($kind) { @(Get-Process Veil -ea 0 | Where-Object { $_.Path -eq "$App\$kind\Veil.exe" }).Count }
$start = Start-Process "$App\Veil.exe" -PassThru
try {
  $js = Wait-For { Engine 'js' }; Check 'the first start opens the JavaScript version' ($js -and (Count 'rust') -eq 0)
  Press $js 'Protection'; Check 'camera blocking starts on' ((Camera $js).Current.ToggleState -eq 'On')
  (Camera $js).Toggle(); Start-Sleep -Milliseconds 700
  Press $js 'Switch to Rust'; Check 'one press only asks' ((Engine 'js') -and (Find-Like $js 'Erase and switch'))
  Press $js 'Erase and switch'
  $rust = Wait-For { Engine 'rust' }; Check 'the Rust version opens and the other has ended' ($rust -and (Count 'js') -eq 0) "js processes: $(Count 'js')"
  Press $rust 'Protection'; Check 'Rust uses the setting changed in JavaScript' ((Camera $rust).Current.ToggleState -eq 'Off')
  (Camera $rust).Toggle(); Start-Sleep -Milliseconds 700
  Press $rust 'Switch to JavaScript'; Press $rust 'Erase and switch'
  $js = Wait-For { Engine 'js' }; Check 'and back again' ($js -and (Count 'rust') -eq 0) "rust processes: $(Count 'rust')"
  Press $js 'Protection'; Check 'JavaScript uses the setting changed in Rust' ((Camera $js).Current.ToggleState -eq 'On')
  Press $js 'Switch to Rust'; Press $js 'Erase and switch'; $rust = Wait-For { Engine 'rust' }
  [void]$rust.CloseMainWindow(); Check 'closing ends everything, with no error' ($start.WaitForExit(15000) -and $start.ExitCode -eq 0 -and (Count 'rust') + (Count 'js') -eq 0) "exit $($start.ExitCode)"
  $start = Start-Process "$App\Veil.exe" -PassThru
  $rust = Wait-For { Engine 'rust' }; Check 'the next start remembers the choice' ($rust -and (Count 'js') -eq 0)
  Start-Process "$App\Veil.exe" -Wait; Check 'a second start only shows the open window' (@(Get-Process Veil -ea 0 | Where-Object { $_.Path -eq "$App\rust\Veil.exe" -and $_.MainWindowHandle -ne 0 }).Count -eq 1)
  [void]$rust.CloseMainWindow(); [void]$start.WaitForExit(15000)
  $left = @(Get-ChildItem "$App\data\temp", "$App\data\temp-rust" -Recurse -ea 0); Check 'no temporary files are left' ($left.Count -eq 0) "$left"
  $aside = @(Get-ChildItem "$App\data" -Filter '*unreadable*'); Check 'neither version found the shared file unreadable' ($aside.Count -eq 0)
  $r = Start-Process "$App\Veil.exe" '--remote-debugging-port=9333' -PassThru -Wait; Check 'the starter refuses remote control switches' ($r.ExitCode -eq 3) "exit $($r.ExitCode)"
} catch { Check 'ran to the end' $false $_ }
finally { Get-Process Veil -ea 0 | Where-Object { $_.Path -like "$App\*" } | Stop-Process -Force -ea 0 }
if ($script:bad) { "$script:bad failed"; exit 1 } else { 'all passed' }
