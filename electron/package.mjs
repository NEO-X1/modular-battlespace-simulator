// Packages the built game (dist/) and the desktop shell into release/MBS-win32-x64/MBS.exe.
// Run through `npm run package`, which builds dist/ first.

import { packager } from '@electron/packager';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const keep = /^\/(dist|electron|package\.json)(\/|$)/;
const icon = fileURLToPath( new URL( './icon.ico', import.meta.url ) );
const { productName } = JSON.parse( fs.readFileSync( new URL( '../package.json', import.meta.url ), 'utf8' ) );

const [ out ] = await packager( {
	dir: '.',
	name: 'MBS',
	executableName: 'MBS',
	platform: 'win32',
	arch: 'x64',
	out: 'release',
	overwrite: true,
	asar: true,
	prune: true,
	ignore: ( p ) => ( p !== '' && ! keep.test( p ) ) || p === '/electron/package.mjs' || p === '/electron/dev.mjs',
	icon: fs.existsSync( icon ) ? icon : undefined,
	appCopyright: 'MIT license, see LICENSE and CREDITS.md',
	win32metadata: { CompanyName: 'MBS', FileDescription: productName, ProductName: productName },
} );

for ( const f of [ 'LICENSE', 'CREDITS.md' ] ) fs.copyFileSync( f, `${ out }/${ f }` );
console.log( `\nPackaged: ${ out }\\MBS.exe` );
