// Downloads scanned props from Poly Haven (CC0, glTF 1K) and packs them for the engine:
//   node tools/fetch-props.mjs
//
// public/models/scans/
//   scans.bin / scans.json   every model's triangles in one buffer: vertex = position (3), normal (3),
//                            uv (2), texture layer (1) floats; uint32 indices. scans.json lists each model
//                            (vertex / index range, bounds in metres, thermal class) and the texture layers
//   <layer>_{a,n,r}.jpg      per material: albedo (sRGB), OpenGL normal, ARM (occlusion, roughness, metal)
//   CREDITS.md
//
// Models are baked with their node transforms, y up, metres, then re-centred: x / z centred, resting on y = 0.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname( fileURLToPath( import.meta.url ) );
const RAW = path.join( HERE, '.raw', 'scans' );
const OUT = path.join( HERE, '../public/models/scans' );

// name -> thermal class (Thermal.js: 0 masonry, 1 asphalt, 2 dirt / rubber, 3 rubble, 4 bare metal,
// 5 painted metal, 6 fabric / plastic, 7 glass, 8 vegetation)
export const MODELS = {
	covered_car: 6, old_tyre: 2, rusted_wheel_rim_01: 4, Barrel_01: 5, barrel_03: 4, portable_generator: 5,
	propane_tank: 5, small_lpg_tank: 5, plastic_crate_01: 6, wooden_crate_02: 0, metal_trash_can: 5,
	trashbag: 6, plastic_monobloc_chair_01: 6, cardboard_box_01: 6, old_military_crate: 0,
};

const API = 'https://api.polyhaven.com';
const get = async ( url, file ) => {

	if ( file && fs.existsSync( file ) ) return fs.readFileSync( file );
	const r = await fetch( url );
	if ( ! r.ok ) throw new Error( `${ url }: ${ r.status }` );
	const b = Buffer.from( await r.arrayBuffer() );
	if ( file ) {

		fs.mkdirSync( path.dirname( file ), { recursive: true } );
		fs.writeFileSync( file, b );

	}

	return b;

};

const COMP = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const READ = { 5126: [ 'getFloat32', 4 ], 5125: [ 'getUint32', 4 ], 5123: [ 'getUint16', 2 ], 5121: [ 'getUint8', 1 ] };

function accessor( gltf, bin, i ) {

	const a = gltf.accessors[ i ], bv = gltf.bufferViews[ a.bufferView ];
	const n = COMP[ a.type ], [ fn, size ] = READ[ a.componentType ];
	const stride = bv.byteStride || n * size;
	const dv = new DataView( bin.buffer, bin.byteOffset + ( bv.byteOffset || 0 ) + ( a.byteOffset || 0 ) );
	const out = new Float64Array( a.count * n );
	for ( let k = 0; k < a.count; k ++ ) for ( let c = 0; c < n; c ++ ) out[ k * n + c ] = dv[ fn ]( k * stride + c * size, true );
	return out;

}

// 4x4 column-major helpers
const mul = ( a, b ) => {

	const o = new Array( 16 ).fill( 0 );
	for ( let r = 0; r < 4; r ++ ) for ( let c = 0; c < 4; c ++ ) for ( let k = 0; k < 4; k ++ ) o[ c * 4 + r ] += a[ k * 4 + r ] * b[ c * 4 + k ];
	return o;

};

function nodeMatrix( n ) {

	if ( n.matrix ) return n.matrix;
	const [ x, y, z, w ] = n.rotation || [ 0, 0, 0, 1 ], [ sx, sy, sz ] = n.scale || [ 1, 1, 1 ], [ tx, ty, tz ] = n.translation || [ 0, 0, 0 ];
	return [
		( 1 - 2 * ( y * y + z * z ) ) * sx, 2 * ( x * y + z * w ) * sx, 2 * ( x * z - y * w ) * sx, 0,
		2 * ( x * y - z * w ) * sy, ( 1 - 2 * ( x * x + z * z ) ) * sy, 2 * ( y * z + x * w ) * sy, 0,
		2 * ( x * z + y * w ) * sz, 2 * ( y * z - x * w ) * sz, ( 1 - 2 * ( x * x + y * y ) ) * sz, 0,
		tx, ty, tz, 1,
	];

}

fs.mkdirSync( OUT, { recursive: true } );
const verts = [], index = [], models = [], layers = [], credits = [];
for ( const [ name, thermal ] of Object.entries( MODELS ) ) {

	const [ info, files ] = await Promise.all( [ get( `${ API }/info/${ name }` ), get( `${ API }/files/${ name }` ) ].map( ( p ) => p.then( ( b ) => JSON.parse( b ) ) ) );
	const g = files.gltf[ '1k' ].gltf;
	const dir = path.join( RAW, name );
	const gltf = JSON.parse( await get( g.url, path.join( dir, name + '.gltf' ) ) );
	const base = g.url.slice( 0, g.url.lastIndexOf( '/' ) + 1 );
	for ( const [ rel, f ] of Object.entries( g.include ) ) await get( f.url || base + rel, path.join( dir, rel ) );
	const bin = fs.readFileSync( path.join( dir, gltf.buffers[ 0 ].uri ) );

	// materials -> layers (keyed by the albedo image)
	const matLayer = ( gltf.materials || [] ).map( ( m ) => {

		const img = ( t ) => t ? gltf.images[ gltf.textures[ t.index ].source ].uri : null;
		const pb = m.pbrMetallicRoughness || {};
		const a = img( pb.baseColorTexture ), nrm = img( m.normalTexture ), r = img( pb.metallicRoughnessTexture );
		if ( ! a ) return - 1;
		const key = path.basename( a ).replace( /_diff_1k\.jpg$|\.jpg$/, '' );
		let li = layers.findIndex( ( l ) => l.key === key );
		if ( li < 0 ) {

			li = layers.length;
			layers.push( { key } );
			fs.copyFileSync( path.join( dir, a ), path.join( OUT, `${ key }_a.jpg` ) );
			if ( nrm ) fs.copyFileSync( path.join( dir, nrm ), path.join( OUT, `${ key }_n.jpg` ) );
			if ( r ) fs.copyFileSync( path.join( dir, r ), path.join( OUT, `${ key }_r.jpg` ) );

		}

		return li;

	} );

	// walk the scene, bake transforms
	const v0 = verts.length / 9, i0 = index.length;
	const walk = ( ni, parent ) => {

		const n = gltf.nodes[ ni ];
		const M = mul( parent, nodeMatrix( n ) );
		if ( n.mesh !== undefined ) for ( const p of gltf.meshes[ n.mesh ].primitives ) {

			const P = accessor( gltf, bin, p.attributes.POSITION );
			const N = p.attributes.NORMAL !== undefined ? accessor( gltf, bin, p.attributes.NORMAL ) : null;
			const T = p.attributes.TEXCOORD_0 !== undefined ? accessor( gltf, bin, p.attributes.TEXCOORD_0 ) : null;
			const I = p.indices !== undefined ? accessor( gltf, bin, p.indices ) : null;
			const layer = p.material !== undefined ? matLayer[ p.material ] : - 1;
			const base = verts.length / 9;
			for ( let k = 0; k < P.length / 3; k ++ ) {

				const x = P[ k * 3 ], y = P[ k * 3 + 1 ], z = P[ k * 3 + 2 ];
				verts.push( M[ 0 ] * x + M[ 4 ] * y + M[ 8 ] * z + M[ 12 ], M[ 1 ] * x + M[ 5 ] * y + M[ 9 ] * z + M[ 13 ], M[ 2 ] * x + M[ 6 ] * y + M[ 10 ] * z + M[ 14 ] );
				let nx = 0, ny = 1, nz = 0;
				if ( N ) {

					const a = N[ k * 3 ], b = N[ k * 3 + 1 ], c = N[ k * 3 + 2 ];
					nx = M[ 0 ] * a + M[ 4 ] * b + M[ 8 ] * c; ny = M[ 1 ] * a + M[ 5 ] * b + M[ 9 ] * c; nz = M[ 2 ] * a + M[ 6 ] * b + M[ 10 ] * c;
					const l = Math.hypot( nx, ny, nz ) || 1;
					nx /= l; ny /= l; nz /= l;

				}

				verts.push( nx, ny, nz, T ? T[ k * 2 ] : 0, T ? T[ k * 2 + 1 ] : 0, layer );

			}

			const cnt = I ? I.length : P.length / 3;
			for ( let k = 0; k < cnt; k ++ ) index.push( base + ( I ? I[ k ] : k ) );

		}

		for ( const c of n.children || [] ) walk( c, M );

	};

	const scene = gltf.scenes[ gltf.scene || 0 ];
	for ( const r of scene.nodes ) walk( r, [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ] );

	// re-centre on the ground
	const v1 = verts.length / 9;
	const mn = [ Infinity, Infinity, Infinity ], mx = [ - Infinity, - Infinity, - Infinity ];
	for ( let k = v0; k < v1; k ++ ) for ( let c = 0; c < 3; c ++ ) {

		mn[ c ] = Math.min( mn[ c ], verts[ k * 9 + c ] );
		mx[ c ] = Math.max( mx[ c ], verts[ k * 9 + c ] );

	}

	const off = [ ( mn[ 0 ] + mx[ 0 ] ) / 2, mn[ 1 ], ( mn[ 2 ] + mx[ 2 ] ) / 2 ];
	for ( let k = v0; k < v1; k ++ ) for ( let c = 0; c < 3; c ++ ) verts[ k * 9 + c ] -= off[ c ];
	const size = [ mx[ 0 ] - mn[ 0 ], mx[ 1 ] - mn[ 1 ], mx[ 2 ] - mn[ 2 ] ];
	models.push( { name, vertexStart: v0, vertexCount: v1 - v0, indexStart: i0, indexCount: index.length - i0, size, thermal } );
	credits.push( `- ${ info.name } (\`${ name }\`) by ${ Object.keys( info.authors || {} ).join( ', ' ) }` );
	console.log( `${ name.padEnd( 28 ) } ${ ( ( index.length - i0 ) / 3 ).toString().padStart( 6 ) } tris  ${ size.map( ( s ) => s.toFixed( 2 ) ).join( ' x ' ) } m` );

}

const vb = Buffer.from( new Float32Array( verts ).buffer );
const ib = Buffer.from( new Uint32Array( index ).buffer );
fs.writeFileSync( path.join( OUT, 'scans.bin' ), Buffer.concat( [ vb, ib ] ) );
fs.writeFileSync( path.join( OUT, 'scans.json' ), JSON.stringify( { vertexFloats: 9, vertexCount: verts.length / 9, indexCount: index.length, indexByteOffset: vb.length, models, layers: layers.map( ( l ) => l.key ) }, null, '\t' ) + '\n' );
fs.writeFileSync( path.join( OUT, 'CREDITS.md' ), '# Scanned props\n\nFrom [Poly Haven](https://polyhaven.com), CC0.\n\n' + credits.join( '\n' ) + '\n' );
console.log( `\n${ models.length } models, ${ layers.length } texture layers, ${ ( index.length / 3 / 1000 ).toFixed( 0 ) }k triangles` );
