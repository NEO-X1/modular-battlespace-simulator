// Downloads the city's tiling surface textures from Poly Haven (CC0) into public/textures/city/:
//   node tools/fetch-textures.mjs
//
//   <name>_a.jpg   albedo (sRGB), 1K
//   <name>_n.jpg   normal map (OpenGL convention)
//   <name>_r.jpg   ARM: R ambient occlusion, G roughness, B metalness
//   city.json      the layer list in order (layer index = position) with each texture's real-world
//                  size in metres (one texture repeat), read from Poly Haven's metadata
//
// The layer order is the contract with src/city/CityMaterial.js (LAYER).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.join( path.dirname( fileURLToPath( import.meta.url ) ), '../public/textures/city' );

export const TEXTURES = [
	'cracked_concrete_wall', // 0 concrete facades
	'beige_wall_001', // 1 beige plaster
	'concrete_wall_003', // 2 cast concrete
	'worn_plaster_wall', // 3 pale worn plaster
	'large_sandstone_blocks', // 4 old city limestone
	'worn_cracked_plaster', // 5 cracked plaster
	'asphalt_02', // 6 asphalt (cracked)
	'concrete_pavement', // 7 sidewalk slabs
	'concrete_floor_worn_001', // 8 curbs, roofs, slabs, trim
	'concrete_debris', // 9 rubble
	'rusty_metal_02', // 10 rusted steel
	'gravelly_sand', // 11 dust, dirt lots
	'rebar_reinforced_concrete', // 12 broken slabs, exposed rebar
	'painted_concrete', // 13 barriers, T-walls
];

const API = 'https://api.polyhaven.com';
const json = async ( url ) => {

	const r = await fetch( url );
	if ( ! r.ok ) throw new Error( `${ url }: ${ r.status }` );
	return r.json();

};

fs.mkdirSync( OUT, { recursive: true } );
const layers = [];
for ( const name of TEXTURES ) {

	const [ info, files ] = await Promise.all( [ json( `${ API }/info/${ name }` ), json( `${ API }/files/${ name }` ) ] );
	const pick = ( ...keys ) => {

		for ( const k of keys ) if ( files[ k ]?.[ '1k' ]?.jpg ) return files[ k ][ '1k' ].jpg.url;
		throw new Error( `${ name }: none of ${ keys.join( ', ' ) } at 1k jpg` );

	};

	const maps = { a: pick( 'Diffuse', 'diff' ), n: pick( 'nor_gl' ), r: pick( 'arm' ) };
	for ( const [ suffix, url ] of Object.entries( maps ) ) {

		const file = path.join( OUT, `${ name }_${ suffix }.jpg` );
		if ( fs.existsSync( file ) ) continue;
		const r = await fetch( url );
		if ( ! r.ok ) throw new Error( `${ url }: ${ r.status }` );
		fs.writeFileSync( file, Buffer.from( await r.arrayBuffer() ) );

	}

	// dimensions: [ width, height ] in millimetres
	const [ w, h ] = info.dimensions || [ 2000, 2000 ];
	layers.push( { name, title: info.name, authors: Object.keys( info.authors || {} ), size: [ w / 1000, h / 1000 ] } );
	console.log( `${ String( layers.length - 1 ).padStart( 2 ) } ${ name.padEnd( 26 ) } ${ ( w / 1000 ).toFixed( 2 ) } x ${ ( h / 1000 ).toFixed( 2 ) } m` );

}

fs.writeFileSync( path.join( OUT, 'city.json' ), JSON.stringify( { source: 'Poly Haven (CC0)', layers }, null, '\t' ) + '\n' );
fs.writeFileSync( path.join( OUT, 'CREDITS.md' ), '# City textures\n\nAll from [Poly Haven](https://polyhaven.com), CC0.\n\n' +
	layers.map( ( l ) => `- ${ l.title } (\`${ l.name }\`) by ${ l.authors.join( ', ' ) }` ).join( '\n' ) + '\n' );
