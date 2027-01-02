$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$inputData=ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$opts=[Xml.XmlReaderSettings]::new()
$opts.DtdProcessing=[Xml.DtdProcessing]::Prohibit
$opts.XmlResolver=$null
$doc=[Xml.XmlDocument]::new()
$doc.PreserveWhitespace=$true
$doc.XmlResolver=$null
$reader=[Xml.XmlReader]::Create($env:BAS_XML_RESOURCE_SOURCE,$opts)
try {$doc.Load($reader)} finally {$reader.Dispose()}
$root=$doc.SelectSingleNode('/BrowserAutomationStudioProject')
$lists=$root.SelectNodes('ModelList')
if ($lists.Count -gt 1) {throw 'models'}
if (!$lists.Count) {$list=$root.AppendChild($doc.CreateElement('ModelList'))} else {$list=$lists[0]}
$items=@($list.SelectNodes('Model'))
$targets=@($items | Where-Object { $_.SelectSingleNode('Name').InnerText -ceq $inputData.name })
function Set-BasField($node,[string]$tag,[string]$value,[bool]$localized=$false) {
    $children=$node.SelectNodes($tag)
    if ($children.Count -gt 1) { throw 'duplicate' }
    if ($children.Count) { $child=$children[0] } else { $child=$node.AppendChild($doc.CreateElement($tag)) }
    if ($localized) {
        $child.SetAttribute('ru',$value)
        $child.SetAttribute('en',$value)
    } else { $child.InnerText=$value }
}
if ($inputData.op -eq 'create') {
    if (@($items | Where-Object {$_.SelectSingleNode('Name').InnerText -ieq $inputData.name}).Count) {throw 'exists'}
    $item=$list.AppendChild($doc.CreateElement('Model'))
    Set-BasField $item Name $inputData.name
    Set-BasField $item Type $inputData.type
    Set-BasField $item Value $(if($inputData.type -eq 'FixedInteger'){'0'}else{''})
    Set-BasField $item Visible '1'
    Set-BasField $item Enabled '1'
    Set-BasField $item Description $inputData.name $true
    Set-BasField $item SectionName '' $true
} else {
    if ($targets.Count -ne 1) {throw 'missing'}
    $item=$targets[0]
}
if ($inputData.op -eq 'delete') { $null=$list.RemoveChild($item) }
if ($inputData.op -eq 'rename') {
    if (@($items | Where-Object {$_.SelectSingleNode('Name').InnerText -ieq $inputData.newName}).Count) {throw 'exists'}
    Set-BasField $item Name $inputData.newName
}
if ($null -ne $inputData.label) {Set-BasField $item Description $inputData.label $true}
if ($null -ne $inputData.group) {Set-BasField $item SectionName $inputData.group $true}
if ($null -ne $inputData.visible) {Set-BasField $item Visible ([int]$inputData.visible)}
if ($null -ne $inputData.enabled) {Set-BasField $item Enabled ([int]$inputData.enabled)}
if ($null -ne $inputData.required) {Set-BasField $item NotEmpty ([int]$inputData.required)}
if ($null -ne $inputData.multiline) {Set-BasField $item MultiLine ([int]$inputData.multiline)}
if ($null -ne $inputData.min) {Set-BasField $item MinValue $inputData.min}
if ($null -ne $inputData.max) {Set-BasField $item MaxValue $inputData.max}
if ($null -ne $inputData.value) {
    if ($item.Type -notin @('FixedString','FixedInteger')) {throw 'type'}
    Set-BasField $item Value $inputData.value
}
if ($inputData.op -ne 'delete') {
    $value=$item.SelectSingleNode('Value').InnerText
    if (($null -ne $inputData.min -or $null -ne $inputData.max) -and $item.Type -ne 'FixedInteger') {throw 'numeric only'}
    if ($null -ne $inputData.multiline -and $item.Type -ne 'FixedString') {throw 'text only'}
    if ($item.Type -eq 'FixedInteger') {
        if ($value -notmatch '^-?\d+$') {throw 'integer'}
        if (($item.MinValue -and [int]$value -lt [int]$item.MinValue) -or ($item.MaxValue -and [int]$value -gt [int]$item.MaxValue)) {throw 'range'}
    }
    if ($item.Type -eq 'FixedString' -and (($item.NotEmpty -eq '1' -and !$value) -or ($item.MultiLine -ne '1' -and $value -match '[\r\n]'))) {throw 'value'}
}
[Console]::Out.Write($doc.OuterXml)
