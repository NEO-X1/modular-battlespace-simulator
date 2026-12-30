import { Texture } from '../engine/gpu/Texture.js';
import { generateMipmaps } from '../engine/gpu/Mipmaps.js';
import { decodeImage } from '../engine/loaders/GLTF.js';

// The scanned surface textures (Poly Haven, CC0; fetched by tools/fetch-textures.mjs) as three texture
// arrays, one layer per surface: albedo (sRGB), OpenGL normal, ARM (occlusion, roughness, metalness).
// city.json lists the layers in order with each texture's real-world size (one repeat, metres).

const BASE = ( ( import.meta.env && import.meta.env.BASE_URL ) || '/' ) + 'textures/city/';

async function bytes( url ) {

	const res = await fetch( url );
	if ( ! res.ok ) throw new Error( `${ url }: ${ res.status }` );
	return new Uint8Array( await res.arrayBuffer() );

}

function arrayTexture( label, images, srgb ) {

	const w = images[ 0 ].width, h = images[ 0 ].height;
	const data = new Uint8Array( w * h * 4 * images.length );
	images.forEach( ( im, i ) => {

		if ( im.width !== w || im.height !== h ) throw new Error( `${ label } layer ${ i } is ${ im.width }x${ im.height }, expected ${ w }x${ h }` );
		data.set( im.data, w * h * 4 * i );

	} );
	const tex = new Texture( { label, width: w, height: h, depth: images.length, dimension: '2d-array', format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm', mips: true, usage: [ 'sample', 'copyDst' ], data } );
	tex.getGPU();
	generateMipmaps( tex );
	return tex;

}

// -> { albedo, normal, arm, layers: [ { name, size: [ w, h ] } ] }
export async function loadCityTextures( onLayer = () => {} ) {

	const info = JSON.parse( new TextDecoder().decode( await bytes( BASE + 'city.json' ) ) );
	let done = 0;
	const total = info.layers.length * 3;
	const load = ( name, map ) => bytes( `${ BASE }${ name }_${ map }.jpg` )
		.then( ( b ) => decodeImage( b, 'image/jpeg' ) )
		.then( ( im ) => ( onLayer( ++ done / total ), im ) );
	const maps = await Promise.all( [ 'a', 'n', 'r' ].map( ( m ) => Promise.all( info.layers.map( ( l ) => load( l.name, m ) ) ) ) );
	return {
		albedo: arrayTexture( 'cityAlbedo', maps[ 0 ], true ),
		normal: arrayTexture( 'cityNormal', maps[ 1 ], false ),
		arm: arrayTexture( 'cityARM', maps[ 2 ], false ),
		layers: info.layers,
	};

}
