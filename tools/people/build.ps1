# Converts the Rocketbox people (downloaded by tools/people/fetch.mjs) to public/models/people/*.glb with Blender.
#   powershell -ExecutionPolicy Bypass -File tools\people\build.ps1 [-Blender <path to blender.exe>]
# Blender 4.2+ (tested with 4.5): from blender.org, the Microsoft Store or winget (BlenderFoundation.Blender.LTS.4.5).
param( [string]$Blender = '' )
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Resolve-Path (Join-Path $here '..\..')
$raw = Join-Path $root 'tools\.raw\rocketbox'
$out = Join-Path $root 'public\models\people'
if ( -not $Blender ) {
	$cands = @( (Get-Command blender -ErrorAction SilentlyContinue).Source ) + ( Get-ChildItem 'C:\Program Files\Blender Foundation\*\blender.exe', 'E:\Tools\*\blender.exe' -ErrorAction SilentlyContinue | ForEach-Object FullName )
	$Blender = $cands | Where-Object { $_ } | Select-Object -First 1
}
if ( -not $Blender ) { throw 'Blender not found: install it, or pass -Blender <path to blender.exe>' }
New-Item -ItemType Directory -Force $out | Out-Null
Copy-Item (Join-Path $raw 'LICENSE.md') (Join-Path $out 'LICENSE-Rocketbox.md') -Force
$avatars = [ordered]@{
	'Adults\Male_Adult_01' = 'man01'; 'Adults\Male_Adult_02' = 'man02'; 'Adults\Male_Adult_03' = 'man03'
	'Adults\Male_Adult_05' = 'man05'; 'Adults\Male_Adult_08' = 'man08'; 'Adults\Male_Adult_11' = 'man11'
	'Adults\Female_Adult_01' = 'woman01'; 'Adults\Female_Adult_03' = 'woman03'; 'Adults\Female_Adult_05' = 'woman05'
}
# Blender writes warnings to stderr: not fatal
$ErrorActionPreference = 'Continue'
foreach ( $dir in $avatars.Keys ) {
	$name = Split-Path $dir -Leaf
	$g = if ( $name -like 'Female*' ) { 'f' } else { 'm' }
	$clips = Get-ChildItem (Join-Path $raw 'clips') -Filter "${g}_*.fbx" | ForEach-Object FullName
	$glb = Join-Path $out ( $avatars[ $dir ] + '.glb' )
	& $Blender -b --python (Join-Path $here 'convert.py') -- (Join-Path $raw "$dir\$name.fbx") (Join-Path $raw "$dir\Textures") (Join-Path $raw "tex\$name") $glb @clips 2>&1 | Select-String 'TEXTURES|BAKED|EXPORTED|Error|NO ACTION' | ForEach-Object { "  $_" }
	if ( Test-Path $glb ) { '{0}: {1:N1} MB' -f $avatars[ $dir ], ( (Get-Item $glb).Length / 1MB ) } else { "$($avatars[ $dir ]): FAILED" }
}
# the game loads whatever is listed here (men become fighters or civilians, women civilians)
$men = @( Get-ChildItem $out -Filter 'man*.glb' | ForEach-Object Name )
$women = @( Get-ChildItem $out -Filter 'woman*.glb' | ForEach-Object Name )
if ( $men.Count -and $women.Count ) {
	( @{ men = $men; women = $women } | ConvertTo-Json -Compress ) | Set-Content -Encoding ascii (Join-Path $out 'people.json')
	"people.json: $($men.Count) men, $($women.Count) women"
}
