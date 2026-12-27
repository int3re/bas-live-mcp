# Windows PowerShell. Values are read only from stdin or a dedicated environment
# variable. No command-line values, echo, transcript output or exception details.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
try {
    $values = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
    $file = $env:BAS_RECORD_COPY
    $settings = [Xml.XmlReaderSettings]::new()
    $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $xml = [Xml.XmlDocument]::new()
    $xml.PreserveWhitespace = $true
    $xml.XmlResolver = $null
    $reader = [Xml.XmlReader]::Create($file,$settings)
    try { $xml.Load($reader) } finally { $reader.Dispose() }
    $lists = $xml.SelectNodes('/BrowserAutomationStudioProject/ModelList')
    if ($lists.Count -ne 1) { exit 2 }
    $models = $lists[0].SelectNodes('Model')
    foreach ($pair in $values.PSObject.Properties) {
        $key = $pair.Name
        $matchesByName = @($models | Where-Object { $_.SelectSingleNode('Name').InnerText -ceq $key })
        if ($matchesByName.Count -ne 1) { exit 3 }
        $model = $matchesByName[0]
        if ($model.SelectNodes('Value').Count -ne 1) { exit 4 }
        $inputValue = $pair.Value
        if ($inputValue -is [PSCustomObject]) {
            if ($inputValue.fromEnv -ne $true -or $key -cnotmatch '^[A-Za-z_][A-Za-z0-9_]*$') { exit 5 }
            $inputValue = [Environment]::GetEnvironmentVariable('BAS_RESOURCE_'+$key)
            if ($null -eq $inputValue) { exit 6 }
        }
        $value = [string]$inputValue
        if ($value.Length -gt 16384 -or $value.Contains([char]0)) { exit 7 }
        if ($model.Type -ceq 'FixedInteger') {
            if ($value -notmatch '^-?\d+$') { exit 8 }
            $n = [int]$value
            if (($model.MinValue -and $n -lt [int]$model.MinValue) -or
                ($model.MaxValue -and $n -gt [int]$model.MaxValue)) { exit 9 }
        } elseif ($model.Type -ceq 'FixedString') {
            if (($model.NotEmpty -eq '1' -and !$value) -or
                ($model.MultiLine -ne '1' -and $value -match '[\r\n]')) { exit 10 }
        } else { exit 11 }
        $model.SelectSingleNode('Value').InnerText = $value
    }
    $xml.Save($file)
} catch { exit 12 }
