param([string]$Target,[string]$Expected,[string]$WriterLock)
$ErrorActionPreference='Stop'
$guard=$null;$out=$null
try {
 [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($WriterLock)) | Out-Null
 $guard=[IO.File]::Open($WriterLock,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
 if(([IO.File]::GetAttributes($Target) -band [IO.FileAttributes]::ReparsePoint) -ne 0){exit 4}
 $out=[IO.File]::Open($Target,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
 $sha=[Security.Cryptography.SHA256]::Create();$actual=[BitConverter]::ToString($sha.ComputeHash($out)).Replace('-','').ToLowerInvariant();$sha.Dispose()
 if($actual -ne $Expected){exit 3}
 $bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd());$start=$out.Length
 try{$out.Position=$start;$out.Write($bytes,0,$bytes.Length);$out.Flush($true)}catch{$out.SetLength($start);throw}
} catch {exit 2} finally {if($out){$out.Dispose()};if($guard){$guard.Dispose()}}
