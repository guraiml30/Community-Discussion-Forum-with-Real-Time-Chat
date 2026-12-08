# PowerShell entry point: forwards to runall.cmd (one implementation, no execution-policy issues).
#   .\runall.ps1            .\runall.ps1 status            .\runall.ps1 logs api
& "$PSScriptRoot\runall.cmd" @args
exit $LASTEXITCODE
