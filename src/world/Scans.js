import { BufferGeometry, Float32BufferAttribute, Uint32BufferAttribute, Group, Mesh } from '../engine/index.js';
import { Texture } from '../engine/gpu/Texture.js';
import { generateMipmaps } from '../engine/gpu/Mipmaps.js';
import { decodeImage } from '../engine/loaders/GLTF.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { standard } from '../materials/Materials.js';
import { thermalModule, thermalOutput } from '../thermal/Thermal.js';

// Photo-scanned props (Poly Haven, CC0; packed by tools/fetch-props.mjs): barrels, tyres, gas
// bottles, a generator, crates, rubbish, plastic chairs, a car under its cover.
//
//   const scans = await loadScans()
//   const set = new ScanSet( scans )               // collects placed copies, merged per 192 m chunk
//   set.place( 'Barrel_01', x, y, z, yaw, { scale, tilt } )
//   set.build( parent )                             // meshes (one per chunk)
//
// One material for all of them: three texture arrays (albedo, OpenGL normal, ARM) indexed by the
// vertex's layer, normals from the scan's normal map in a derivative tangent frame, and the thermal
// output by the model's class (scans.json).

const BASE = ( ( import.meta.env && import.meta.env.BASE_URL ) || '/' ) + 'models/scans/';
const CHUNK = 192;

async function bytes( url ) {

	const r = await fetch( url );
	if ( ! r.ok ) throw new Error( `${ url }: ${ r.status }` );
	return r.arrayBuffer();

}

function arrayTexture( label, images, srgb ) {

	const w = images[ 0 ].width, h = images[ 0 ].height;
	const data = new Uint8Array( w * h * 4 * images.length );
	images.forEach( ( im, i ) => data.set( im.data, w * h * 4 * i ) );
	const tex = new Texture( { label, width: w, height: h, depth: images.length, dimension: '2d-array', format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm', mips: true, usage: [ 'sample', 'copyDst' ], data } );
	tex.getGPU();
	generateMipmaps( tex );
	return tex;

}

export async function loadScans( onProgress = () => {} ) {

	const info = await ( await fetch( BASE + 'scans.json' ) ).json();
	const bin = await bytes( BASE + 'scans.bin' );
	const verts = new Float32Array( bin, 0, info.vertexCount * info.vertexFloats );
	const index = new Uint32Array( bin, info.indexByteOffset, info.indexCount );
	let done = 0;
	const total = info.layers.length * 3;
	const load = ( name ) => bytes( BASE + name ).then( ( b ) => decodeImage( new Uint8Array( b ), 'image/jpeg' ) ).then( ( im ) => ( onProgress( ++ done / total ), im ) );
	const maps = await Promise.all( [ 'a', 'n', 'r' ].map( ( m ) => Promise.all( info.layers.map( ( l ) => load( `${ l }_${ m }.jpg` ) ) ) ) );
	const textures = { a: arrayTexture( 'scanAlbedo', maps[ 0 ], true ), n: arrayTexture( 'scanNormal', maps[ 1 ], false ), r: arrayTexture( 'scanARM', maps[ 2 ], false ) };
	const models = {};
	for ( const m of info.models ) models[ m.name ] = m;
	return { info, verts, index, textures, models, material: createScanMaterial( textures ) };

}

function createScanMaterial( T ) {

	const m = standard( {
		modules: [ commonModule, thermalModule ],
		attributes: { aLayer: 'f32', aTh: 'f32' },
		varyings: { vLayer: 'f32', vTh: 'f32' },
		textures: { scanA: T.a, scanN: T.n, scanR: T.r },
		vertex: '\to.vLayer = v.aLayer;\n\to.vTh = v.aTh;\n',
		output: thermalOutput( 'i32( round( in.vs.vTh ) )' ),
	} );
	m.name = 'scans';
	m.surface = /* wgsl */`
	let L = i32( round( in.vs.vLayer ) );
	let uv = in.uv;
	let P = in.P;
	let N0 = normalize( s.normal );
	// tangent frame from derivatives (uniform control flow); image v runs down
	let dp1 = dpdx( P ); let dp2 = dpdy( P ); let duv1 = dpdx( uv ); let duv2 = dpdy( uv );
	let dp2perp = cross( dp2, N0 ); let dp1perp = cross( N0, dp1 );
	let Tt = dp2perp * duv1.x + dp1perp * duv2.x;
	let Bt = dp2perp * duv1.y + dp1perp * duv2.y;
	let tInv = inverseSqrt( max( max( dot( Tt, Tt ), dot( Bt, Bt ) ), 1e-24 ) );
	let TBN = mat3x3f( Tt * tInv, - Bt * tInv, N0 );
	let a = textureSampleGrad( scanA, smpAnisoRepeat, uv, max( L, 0 ), duv1, duv2 );
	let n = textureSampleGrad( scanN, smpAnisoRepeat, uv, max( L, 0 ), duv1, duv2 );
	let r = textureSampleGrad( scanR, smpAnisoRepeat, uv, max( L, 0 ), duv1, duv2 );
	var tn = n.xyz * 2.0 - 1.0;
	let nLen = length( tn );
	tn = vec3f( tn.xy, max( tn.z, 0.05 ) );
	s.albedo = a.rgb;
	s.normal = normalize( TBN * tn );
	s.ao = r.r;
	s.roughness = max( r.g, sat( ( 1.0 - nLen ) * 4.0 ) );
	s.metalness = r.b;
`;
	return m;

}

export class ScanSet {

	constructor( scans ) {

		this.scans = scans;
		this.chunks = new Map();
		this.count = 0;
		this.triangles = 0;
		// hard cap: what is placed past it is dropped (memory and the GPU budget of an RTX 2050)
		this.budget = 2.4e6;

	}

	has( name ) {

		return !! this.scans.models[ name ];

	}

	size( name ) {

		return this.scans.models[ name ].size;

	}

	// a copy of model `name` standing at (x, y, z), turned by yaw; o: { scale, tilt (rad, about its
	// length), roll }
	place( name, x, y, z, yaw = 0, o = {} ) {

		const m = this.scans.models[ name ];
		if ( ! m || this.triangles + m.indexCount / 3 > this.budget ) return;
		const k = Math.floor( x / CHUNK ) + ',' + Math.floor( z / CHUNK );
		let c = this.chunks.get( k );
		if ( ! c ) {

			c = { pos: [], nrm: [], uv: [], layer: [], th: [], idx: [] };
			this.chunks.set( k, c );

		}

		const V = this.scans.verts, I = this.scans.index;
		const s = o.scale ?? 1;
		const cy = Math.cos( yaw ), sy = Math.sin( yaw );
		const ct = Math.cos( o.tilt || 0 ), st = Math.sin( o.tilt || 0 );
		const cr = Math.cos( o.roll || 0 ), sr = Math.sin( o.roll || 0 );
		// rotate: roll about z, tilt about x, then yaw about y
		const rot = ( px, py, pz ) => {

			let x1 = px * cr - py * sr, y1 = px * sr + py * cr, z1 = pz;
			const y2 = y1 * ct - z1 * st, z2 = y1 * st + z1 * ct;
			y1 = y2;
			z1 = z2;
			return [ x1 * cy + z1 * sy, y1, - x1 * sy + z1 * cy ];

		};

		const base = c.pos.length / 3;
		for ( let i = m.vertexStart; i < m.vertexStart + m.vertexCount; i ++ ) {

			const o9 = i * 9;
			const p = rot( V[ o9 ] * s, V[ o9 + 1 ] * s, V[ o9 + 2 ] * s );
			c.pos.push( p[ 0 ] + x, p[ 1 ] + y, p[ 2 ] + z );
			const nn = rot( V[ o9 + 3 ], V[ o9 + 4 ], V[ o9 + 5 ] );
			c.nrm.push( nn[ 0 ], nn[ 1 ], nn[ 2 ] );
			c.uv.push( V[ o9 + 6 ], V[ o9 + 7 ] );
			c.layer.push( V[ o9 + 8 ] );
			c.th.push( m.thermal );

		}

		for ( let i = m.indexStart; i < m.indexStart + m.indexCount; i ++ ) c.idx.push( I[ i ] - m.vertexStart + base );
		this.count ++;
		this.triangles += m.indexCount / 3;

	}

	build( parent ) {

		const group = new Group();
		group.name = 'scans';
		for ( const c of this.chunks.values() ) {

			const g = new BufferGeometry();
			g.setAttribute( 'position', new Float32BufferAttribute( c.pos, 3 ) );
			g.setAttribute( 'normal', new Float32BufferAttribute( c.nrm, 3 ) );
			g.setAttribute( 'uv', new Float32BufferAttribute( c.uv, 2 ) );
			g.setAttribute( 'aLayer', new Float32BufferAttribute( c.layer, 1 ) );
			g.setAttribute( 'aTh', new Float32BufferAttribute( c.th, 1 ) );
			g.setIndex( new Uint32BufferAttribute( c.idx, 1 ) );
			g.computeBoundingBox();
			g.computeBoundingSphere();
			const mesh = new Mesh( g, this.scans.material );
			mesh.castShadow = true;
			mesh.receiveShadow = true;
			group.add( mesh );

		}

		this.chunks.clear();
		parent.add( group );
		return group;

	}

}
