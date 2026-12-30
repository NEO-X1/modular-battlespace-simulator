// Downloads the Microsoft Rocketbox avatars and animation clips (MIT,
// https://github.com/microsoft/Microsoft-Rocketbox) the people are built from, into tools/.raw/rocketbox:
//   node tools/people/fetch.mjs
// then convert with Blender (tools/people/build.ps1).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname( fileURLToPath( import.meta.url ) );
const RAW = path.join( HERE, '../.raw/rocketbox' );
const REPO = 'microsoft/Microsoft-Rocketbox';

// avatar folder -> output name (men become fighters or civilians at run time; women are civilians)
export const AVATARS = {
	'Adults/Male_Adult_01': 'man01', 'Adults/Male_Adult_02': 'man02', 'Adults/Male_Adult_03': 'man03',
	'Adults/Male_Adult_05': 'man05', 'Adults/Male_Adult_08': 'man08', 'Adults/Male_Adult_11': 'man11',
	'Adults/Female_Adult_01': 'woman01', 'Adults/Female_Adult_03': 'woman03', 'Adults/Female_Adult_05': 'woman05',
};

// clip -> folder (static = in place; xy = locomotion with the forward motion extracted)
export const CLIPS = {
	idle_neutral_01: 'static', idle_neutral_02: 'static', idle_look_around_01: 'static', idle_nervous_01: 'static',
	idle_waiting_01: 'static', gestic_talk_neutral_01: 'static', gestic_talk_excited_01: 'static', cell_phone_talk_01: 'static',
	crouch_idle: 'static', walk_neutral_01: 'xy', walk_fast_01: 'xy', run_neutral_01: 'xy', run_fast_01: 'xy',
};

const api = async ( p ) => {

	const r = await fetch( `https://api.github.com/repos/${ REPO }/contents/${ encodeURI( p ) }`, { headers: { 'User-Agent': 'MQ9-sim' } } );
	if ( ! r.ok ) throw new Error( p + ': ' + r.status );
	return r.json();

};

const get = async ( repoPath, out ) => {

	if ( fs.existsSync( out ) && fs.statSync( out ).size > 1000 ) return;
	fs.mkdirSync( path.dirname( out ), { recursive: true } );
	const u = encodeURI( repoPath );
	for ( const base of [ `https://media.githubusercontent.com/media/${ REPO }/master/`, `https://raw.githubusercontent.com/${ REPO }/master/` ] ) {

		const r = await fetch( base + u );
		if ( r.ok ) {

			fs.writeFileSync( out, Buffer.from( await r.arrayBuffer() ) );
			return;

		}

	}

	throw new Error( 'download failed: ' + repoPath );

};

const jobs = [];
for ( const dir of Object.keys( AVATARS ) ) {

	const name = path.basename( dir );
	jobs.push( [ `Assets/Avatars/${ dir }/Export/${ name }.fbx`, path.join( RAW, dir, `${ name }.fbx` ) ] );
	for ( const f of await api( `Assets/Avatars/${ dir }/Textures` ) ) {

		if ( / - /.test( f.name ) ) continue; // stray work files
		jobs.push( [ f.path, path.join( RAW, dir, 'Textures', f.name ) ] );

	}

}

for ( const [ clip, set ] of Object.entries( CLIPS ) ) for ( const g of [ 'm', 'f' ] ) {

	const folder = set === 'xy' ? 'all_animations_max_motextr_xy' : 'all_animations_max_motextr_static';
	jobs.push( [ `Assets/Animations/${ folder }/${ g }_${ clip }.max.fbx`, path.join( RAW, 'clips', `${ g }_${ clip }.fbx` ) ] );

}

jobs.push( [ 'LICENSE.md', path.join( RAW, 'LICENSE.md' ) ] );
let done = 0, failed = 0;
const queue = [ ...jobs ];
await Promise.all( Array.from( { length: 8 }, async () => {

	while ( queue.length ) {

		const [ src, out ] = queue.shift();
		try {

			await get( src, out );

		} catch ( e ) {

			failed ++;
			console.log( '  missing:', src );

		}

		if ( ++ done % 20 === 0 ) console.log( `${ done } / ${ jobs.length }` );

	}

} ) );
console.log( `${ jobs.length - failed } files in ${ path.relative( process.cwd(), RAW ) }${ failed ? `, ${ failed } missing` : '' }` );
