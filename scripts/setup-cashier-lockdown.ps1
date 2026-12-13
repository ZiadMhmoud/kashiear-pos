<#
.SYNOPSIS
  Level-2 Windows OS lockdown for foxcloud POS shop machines.
  Separates the Cashier Windows account (Standard User) from the Owner Administrator account,
  locks the application installation folder against tampering, and optionally restricts system
  tools (PowerShell, CMD, Registry, Task Manager, scripting hosts, USB write) for the Cashier account only.

.EXAMPLE
  # Inspect current security posture without changing anything
  .\scripts\setup-cashier-lockdown.ps1 -Status

.EXAMPLE
  # Create/harden a Standard User account named "Cashier" and lock the installed app folder
  .\scripts\setup-cashier-lockdown.ps1 -CashierUser "Cashier" -AppDir "C:\Program Files\foxcloud POS" -RestrictTools

.EXAMPLE
  # Revert all restrictions applied to the Cashier account and app folder
  .\scripts\setup-cashier-lockdown.ps1 -CashierUser "Cashier" -Revert
#>

[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$CashierUser = 'Cashier',
  [string]$AppDir = '',
  [switch]$RestrictTools,
  [switch]$BlockUsbWrite,
  [switch]$Status,
  [switch]$Revert
)

$ErrorActionPreference = 'Stop'

$DISALLOWED_TOOLS = @(
  'powershell.exe',
  'powershell_ise.exe',
  'pwsh.exe',
  'cmd.exe',
  'wscript.exe',
  'cscript.exe',
  'mshta.exe',
  'regedit.exe'
)

function Test-IsAdministrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-DefaultAppDir {
  $candidates = @(
    (Join-Path $env:ProgramFiles 'foxcloud POS'),
    (Join-Path $env:LOCALAPPDATA 'Programs\foxcloud POS'),
    (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
  )
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path $candidate)) { return $candidate }
  }
  return $candidates[0]
}

function Get-UserSid([string]$AccountName) {
  try {
    $nt = New-Object System.Security.Principal.NTAccount($AccountName)
    return $nt.Translate([System.Security.Principal.SecurityIdentifier]).Value
  } catch {
    return $null
  }
}

function Get-UserProfilePath([string]$Sid, [string]$AccountName) {
  if ($Sid) {
    $regKey = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$Sid"
    if (Test-Path $regKey) {
      $profilePath = (Get-ItemProperty -Path $regKey -Name 'ProfileImagePath' -ErrorAction SilentlyContinue).ProfileImagePath
      if ($profilePath) { return [Environment]::ExpandEnvironmentVariables($profilePath) }
    }
  }
  return (Join-Path (Split-Path $env:PUBLIC -Parent) $AccountName)
}

function Show-SecurityStatus([string]$TargetUser, [string]$TargetAppDir) {
  Write-Host '=== foxcloud POS Windows Security Posture ===' -ForegroundColor Cyan
  Write-Host ("Current User       : {0} (Admin: {1})" -f $env:USERNAME, (Test-IsAdministrator))

  $userObj = Get-LocalUser -Name $TargetUser -ErrorAction SilentlyContinue
  $sid = Get-UserSid $TargetUser
  if ($userObj) {
    $admins = Get-LocalGroupMember -Group 'Administrators' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name
    $isAdmin = ($admins -match "\\$TargetUser$").Count -gt 0
    Write-Host ("Cashier Account    : {0} | Enabled: {1} | In Administrators: {2}" -f $TargetUser, $userObj.Enabled, $isAdmin)

    $cashierProfile = Get-UserProfilePath -Sid $sid -AccountName $TargetUser
    $cashierDb = Join-Path $cashierProfile 'AppData\Roaming\kashiear\shop.db'
    $ownerDb = Join-Path $env:APPDATA 'kashiear\shop.db'
    Write-Host ("Cashier DB         : {0} (exists: {1})" -f $cashierDb, (Test-Path $cashierDb))
    if ((Test-Path $ownerDb) -and -not (Test-Path $cashierDb)) {
      Write-Host ("WARNING: Store DB exists in current user profile ({0}) but not in {1}'s profile. Move/restore the store DB into {1}'s profile before letting the cashier sign in." -f $ownerDb, $TargetUser) -ForegroundColor Yellow
    }
  } else {
    Write-Host ("Cashier Account    : {0} (not created yet)" -f $TargetUser) -ForegroundColor Yellow
  }

  if (Test-Path $TargetAppDir) {
    Write-Host ("App Directory      : {0}" -f $TargetAppDir)
    $aclOut = & icacls $TargetAppDir 2>&1
    $aclOut | Select-Object -First 8 | ForEach-Object { Write-Host "  $_" }
  } else {
    Write-Host ("App Directory      : {0} (not found)" -f $TargetAppDir) -ForegroundColor Yellow
  }

  try {
    $bde = & manage-bde -status $env:SystemDrive 2>&1 | Out-String
    if ($bde -match 'Protection On|Percentage Encrypted:\s+100') {
      Write-Host ("BitLocker ({0})     : Active" -f $env:SystemDrive) -ForegroundColor Green
    } else {
      Write-Host ("BitLocker ({0})     : Off / Not fully protected (recommended to enable in Windows settings)" -f $env:SystemDrive) -ForegroundColor Yellow
    }
  } catch {
    Write-Host 'BitLocker          : Unable to query (run as Administrator to check)' -ForegroundColor Yellow
  }
}

function Set-CashierUserHivePolicies([string]$UserName, [switch]$EnableRestrictions, [switch]$RemoveRestrictions) {
  $sid = Get-UserSid $UserName
  if (-not $sid) {
    Write-Warning "Could not resolve SID for $UserName; skipping registry policy step."
    return
  }

  $hiveLoadedByScript = $false
  $hivePath = "Registry::HKEY_USERS\$sid"
  $profilePath = Get-UserProfilePath -Sid $sid -AccountName $UserName
  $ntUserDat = Join-Path $profilePath 'NTUSER.DAT'

  if (-not (Test-Path $hivePath)) {
    if (-not (Test-Path $ntUserDat)) {
      Write-Warning "User profile for '$UserName' has not been initialized yet (sign into '$UserName' once, then re-run to apply tool restrictions)."
      return
    }
    $tempMount = "HKU\foxcloud_temp_$UserName"
    & reg load $tempMount $ntUserDat | Out-Null
    if ($LASTEXITCODE -ne 0) {
      Write-Warning "Failed to load NTUSER.DAT for $UserName."
      return
    }
    $hivePath = "Registry::$tempMount"
    $hiveLoadedByScript = $true
  }

  try {
    $sysPolicy = Join-Path $hivePath 'Software\Microsoft\Windows\CurrentVersion\Policies\System'
    $expPolicy = Join-Path $hivePath 'Software\Microsoft\Windows\CurrentVersion\Policies\Explorer'
    $disallowKey = Join-Path $expPolicy 'DisallowRun'

    if ($RemoveRestrictions) {
      foreach ($pair in @(
        @{ Key = $sysPolicy; Name = 'DisableRegistryTools' },
        @{ Key = $sysPolicy; Name = 'DisableCMD' },
        @{ Key = $sysPolicy; Name = 'DisableTaskMgr' },
        @{ Key = $expPolicy; Name = 'NoRun' },
        @{ Key = $expPolicy; Name = 'DisallowRun' }
      )) {
        if (Test-Path $pair.Key) {
          Remove-ItemProperty -Path $pair.Key -Name $pair.Name -ErrorAction SilentlyContinue
        }
      }
      if (Test-Path $disallowKey) {
        Remove-Item -Path $disallowKey -Recurse -Force -ErrorAction SilentlyContinue
      }
      Write-Host "Removed Cashier registry tool restrictions for '$UserName'." -ForegroundColor Green
    } elseif ($EnableRestrictions) {
      New-Item -Path $sysPolicy -Force | Out-Null
      New-Item -Path $expPolicy -Force | Out-Null
      New-Item -Path $disallowKey -Force | Out-Null
      Set-ItemProperty -Path $sysPolicy -Name 'DisableRegistryTools' -Type DWord -Value 1
      Set-ItemProperty -Path $sysPolicy -Name 'DisableCMD' -Type DWord -Value 2
      Set-ItemProperty -Path $sysPolicy -Name 'DisableTaskMgr' -Type DWord -Value 1
      Set-ItemProperty -Path $expPolicy -Name 'NoRun' -Type DWord -Value 1
      Set-ItemProperty -Path $expPolicy -Name 'DisallowRun' -Type DWord -Value 1
      for ($i = 0; $i -lt $DISALLOWED_TOOLS.Count; $i++) {
        Set-ItemProperty -Path $disallowKey -Name ([string]($i + 1)) -Type String -Value $DISALLOWED_TOOLS[$i]
      }
      Write-Host "Applied Cashier-only restrictions (PowerShell, CMD, Regedit, TaskMgr, Run, WSH disabled) for '$UserName'." -ForegroundColor Green
    }
  } finally {
    if ($hiveLoadedByScript) {
      [gc]::Collect()
      [gc]::WaitForPendingFinalizers()
      & reg unload "HKU\foxcloud_temp_$UserName" | Out-Null
    }
  }
}

$resolvedAppDir = if ($AppDir) { $AppDir } else { Get-DefaultAppDir }

if ($Status) {
  Show-SecurityStatus -TargetUser $CashierUser -TargetAppDir $resolvedAppDir
  exit 0
}

if (-not (Test-IsAdministrator)) {
  Write-Error 'Please run PowerShell as Administrator to apply or revert Windows lockdown settings.'
  exit 1
}

if ($Revert) {
  if ($PSCmdlet.ShouldProcess($CashierUser, 'Revert Cashier Windows restrictions and app directory ACLs')) {
    Set-CashierUserHivePolicies -UserName $CashierUser -RemoveRestrictions
    if (Test-Path $resolvedAppDir) {
      & icacls $resolvedAppDir /reset /T /C /Q | Out-Null
      Write-Host "Reset NTFS permissions on '$resolvedAppDir'." -ForegroundColor Green
    }
    $usbPolicy = 'HKLM:\SYSTEM\CurrentControlSet\Control\StorageDevicePolicies'
    if (Test-Path $usbPolicy) {
      Remove-ItemProperty -Path $usbPolicy -Name 'WriteProtect' -ErrorAction SilentlyContinue
      Write-Host 'Cleared USB WriteProtect policy.' -ForegroundColor Green
    }
  }
  exit 0
}

# 1. Ensure dedicated Standard User account exists and is NOT an Administrator
$existingUser = Get-LocalUser -Name $CashierUser -ErrorAction SilentlyContinue
if (-not $existingUser) {
  if ($PSCmdlet.ShouldProcess($CashierUser, 'Create Standard User Windows account')) {
    $password = Read-Host -Prompt "Enter password for new Windows Standard account '$CashierUser'" -AsSecureString
    New-LocalUser -Name $CashierUser -Password $password -FullName 'POS Cashier' -Description 'Standard restricted user for foxcloud POS' -PasswordNeverExpires | Out-Null
    Add-LocalGroupMember -Group 'Users' -Member $CashierUser -ErrorAction SilentlyContinue
    Write-Host "Created Standard User account '$CashierUser'." -ForegroundColor Green
  }
} else {
  Write-Host "Account '$CashierUser' already exists." -ForegroundColor Cyan
}

# Always enforce removal from Administrators group
try {
  $isMember = (Get-LocalGroupMember -Group 'Administrators' -ErrorAction SilentlyContinue | Where-Object { $_.Name -match "\\$CashierUser$" })
  if ($isMember -and $PSCmdlet.ShouldProcess($CashierUser, 'Remove from Administrators group')) {
    Remove-LocalGroupMember -Group 'Administrators' -Member $CashierUser
    Write-Host "Removed '$CashierUser' from Administrators group." -ForegroundColor Yellow
  }
} catch {
  Write-Warning "Could not verify Administrators membership: $($_.Exception.Message)"
}

# 2. Lock Application Directory so Cashier can Read & Execute ONLY (no modifying app.asar / scripts)
if (Test-Path $resolvedAppDir) {
  if ($PSCmdlet.ShouldProcess($resolvedAppDir, 'Restrict app folder to Read & Execute for Cashier/Users')) {
    & icacls $resolvedAppDir /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' 'Users:(OI)(CI)RX' "${CashierUser}:(OI)(CI)RX" | Out-Null
    if ($LASTEXITCODE -eq 0) {
      Write-Host "Locked '$resolvedAppDir': Administrators/SYSTEM=Full, Users/${CashierUser}=Read+Execute only." -ForegroundColor Green
    } else {
      Write-Warning "icacls returned exit code $LASTEXITCODE for '$resolvedAppDir'."
    }
    # If running in portable/dev mode where data/ lives inside $resolvedAppDir, keep data/ writable for the POS account only.
    $portableDataDir = Join-Path $resolvedAppDir 'data'
    if (Test-Path $portableDataDir) {
      & icacls $portableDataDir /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' "${CashierUser}:(OI)(CI)M" | Out-Null
      Write-Host "Kept portable data folder '$portableDataDir' writable for '$CashierUser' and Administrators only." -ForegroundColor Cyan
    }
  }
} else {
  Write-Warning "App directory '$resolvedAppDir' not found. Pass -AppDir to lock the installed POS folder."
}

# 3. Optional Cashier-only tool restrictions (PowerShell, CMD, Regedit, TaskMgr, Run, WSH)
if ($RestrictTools -and $PSCmdlet.ShouldProcess($CashierUser, 'Restrict PowerShell/CMD/Regedit/TaskMgr/Run for Cashier')) {
  Set-CashierUserHivePolicies -UserName $CashierUser -EnableRestrictions
}

# 4. Optional USB Write Protect (prevents copying DB/files out via USB drives while allowing USB scanners/printers)
if ($BlockUsbWrite -and $PSCmdlet.ShouldProcess('HKLM USB Storage', 'Enable USB storage WriteProtect')) {
  $usbPolicy = 'HKLM:\SYSTEM\CurrentControlSet\Control\StorageDevicePolicies'
  New-Item -Path $usbPolicy -Force | Out-Null
  Set-ItemProperty -Path $usbPolicy -Name 'WriteProtect' -Type DWord -Value 1
  Write-Host 'Enabled USB storage WriteProtect (USB barcode scanners/printers continue working).' -ForegroundColor Green
}

Write-Host ''
Show-SecurityStatus -TargetUser $CashierUser -TargetAppDir $resolvedAppDir
Write-Host ''
Write-Host "Next step: Sign into Windows as '$CashierUser' to run foxcloud POS. Its data folder (%APPDATA%\\kashiear) is automatically locked to that account and encrypted with SQLCipher." -ForegroundColor Cyan
