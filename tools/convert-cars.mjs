// Converts the vehicle models in assets/cars/ (glTF binary, e.g. from Sketchfab) for the game:
//   node tools/convert-cars.mjs [--preview]
//
// public/models/cars/
//   cars.bin / cars.json   every model's triangles: vertex = position (3), normal (3), colour (3, linear: the
//                          model's texture baked into the vertices), thermal zone (1) floats; uint32 indices. cars.json: per model its kind(s), ranges, size, texture layer,
//                          bed (technical gun mount) position
//   CREDITS.md             title, author, licence, source of every model (CC-BY needs the credit)
//
// Each model is baked with its node transforms, laid along +x (front at +x, the longest horizontal axis),
// y up, scaled to its real length, centred on x / z and resting on y = 0, simplified to `tris` triangles
// (meshoptimizer). The albedo texture is baked into vertex colours before welding: scanned and generated
// meshes are a soup of UV islands that no simplifier keeps intact, but a welded colour mesh reduces
// cleanly. Zones (VehicleModels VZ) for the thermal signature: engine (the bonnet over the front
// axle), tyres (low, at the axles), exhaust (low at the rear), body.
// --preview writes side / top silhouettes (PNG) of each model to tools/.raw/cars/ to check the orientation.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MeshoptSimplifier } from 'meshoptimizer';
import jpeg from 'jpeg-js';

const HERE = path.dirname( fileURLToPath( import.meta.url ) );
const SRC = path.join( HERE, '../assets/cars' );
const OUT = path.join( HERE, '../public/models/cars' );
const RAW = path.join( HERE, '.raw', 'cars' );
const PREVIEW = process.argv.includes( '--preview' );

// file -> { kinds, length (m), tris, flip (front at -x after the automatic orientation), bed: { x, y } fractions }
const MODELS = {
	'toyota_hilux_pickup_2008.glb': { name: 'hilux', kinds: [ 'pickup', 'technical' ], length: 5.26, tris: 45000, flip: false },
	'toyota_pickup_truck.glb': { name: 'hilux_old', kinds: [ 'pickup', 'technical' ], length: 4.7, tris: 60000, flip: true }, // the principal-axis alignment turns this scan round
};

const COMP = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const READ = { 5126: [ 'getFloat32', 4 ], 5125: [ 'getUint32', 4 ], 5123: [ 'getUint16', 2 ], 5121: [ 'getUint8', 1 ], 5122: [ 'getInt16', 2 ], 5120: [ 'getInt8', 1 ] };
const NORM = { 5121: 255, 5123: 65535, 5120: 127, 5122: 32767 };

function parseGLB( buf ) {

	const jsonLen = buf.readUInt32LE( 12 );
	const json = JSON.parse( buf.slice( 20, 20 + jsonLen ).toString() );
	const binStart = 20 + jsonLen + 8;
	const bin = buf.slice( binStart, binStart + buf.readUInt32LE( 20 + jsonLen ) );
	return { json, bin };

}

function accessor( { json, bin }, i ) {

	const a = json.accessors[ i ], bv = json.bufferViews[ a.bufferView ];
	const n = COMP[ a.type ], [ fn, size ] = READ[ a.componentType ];
	const stride = bv.byteStride || n * size;
	const dv = new DataView( bin.buffer, bin.byteOffset + ( bv.byteOffset || 0 ) + ( a.byteOffset || 0 ) );
	const out = new Float32Array( a.count * n );
	const k = a.normalized ? NORM[ a.componentType ] : 1;
	for ( let e = 0; e < a.count; e ++ ) for ( let c = 0; c < n; c ++ ) out[ e * n + c ] = dv[ fn ]( e * stride + c * size, true ) / k;
	return out;

}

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

// all triangles of the scene in one indexed mesh (positions, normals, uvs)
function bake( g ) {

	const P = [], N = [], T = [], I = [];
	const walk = ( ni, parent ) => {

		const node = g.json.nodes[ ni ];
		const M = mul( parent, nodeMatrix( node ) );
		if ( node.mesh !== undefined ) for ( const p of g.json.meshes[ node.mesh ].primitives ) {

			if ( ( p.mode ?? 4 ) !== 4 ) continue;
			const pos = accessor( g, p.attributes.POSITION );
			const nrm = p.attributes.NORMAL !== undefined ? accessor( g, p.attributes.NORMAL ) : null;
			const uv = p.attributes.TEXCOORD_0 !== undefined ? accessor( g, p.attributes.TEXCOORD_0 ) : null;
			const idx = p.indices !== undefined ? accessor( g, p.indices ) : null;
			const base = P.length / 3;
			for ( let k = 0; k < pos.length / 3; k ++ ) {

				const x = pos[ k * 3 ], y = pos[ k * 3 + 1 ], z = pos[ k * 3 + 2 ];
				P.push( M[ 0 ] * x + M[ 4 ] * y + M[ 8 ] * z + M[ 12 ], M[ 1 ] * x + M[ 5 ] * y + M[ 9 ] * z + M[ 13 ], M[ 2 ] * x + M[ 6 ] * y + M[ 10 ] * z + M[ 14 ] );
				if ( nrm ) {

					const a = nrm[ k * 3 ], b = nrm[ k * 3 + 1 ], c = nrm[ k * 3 + 2 ];
					let nx = M[ 0 ] * a + M[ 4 ] * b + M[ 8 ] * c, ny = M[ 1 ] * a + M[ 5 ] * b + M[ 9 ] * c, nz = M[ 2 ] * a + M[ 6 ] * b + M[ 10 ] * c;
					const l = Math.hypot( nx, ny, nz ) || 1;
					N.push( nx / l, ny / l, nz / l );

				} else N.push( 0, 1, 0 );

				T.push( uv ? uv[ k * 2 ] : 0, uv ? uv[ k * 2 + 1 ] : 0 );

			}

			const cnt = idx ? idx.length : pos.length / 3;
			for ( let k = 0; k < cnt; k ++ ) I.push( base + ( idx ? idx[ k ] : k ) );

		}

		for ( const c of node.children || [] ) walk( c, M );

	};

	const scene = g.json.scenes[ g.json.scene || 0 ];
	for ( const r of scene.nodes ) walk( r, [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ] );
	return { P: new Float32Array( P ), N: new Float32Array( N ), T: new Float32Array( T ), I: new Uint32Array( I ) };

}

function bounds( P ) {

	const mn = [ Infinity, Infinity, Infinity ], mx = [ - Infinity, - Infinity, - Infinity ];
	for ( let i = 0; i < P.length; i += 3 ) for ( let c = 0; c < 3; c ++ ) {

		mn[ c ] = Math.min( mn[ c ], P[ i + c ] );
		mx[ c ] = Math.max( mx[ c ], P[ i + c ] );

	}

	return { mn, mx, size: [ mx[ 0 ] - mn[ 0 ], mx[ 1 ] - mn[ 1 ], mx[ 2 ] - mn[ 2 ] ] };

}

// rotate so that y is up (the smallest extent of a car is not up: its height ~ its width; glTF is y up)
// and the length lies along x; flip: turn 180 degrees about y
function orient( m, cfg ) {

	const { P, N } = m;
	// a scan may sit at an angle: align the main horizontal axis (principal component in x / z) with x
	{

		let mx = 0, mz = 0;
		const n = P.length / 3;
		for ( let i = 0; i < P.length; i += 3 ) {

			mx += P[ i ] / n;
			mz += P[ i + 2 ] / n;

		}

		let xx = 0, zz = 0, xz = 0;
		for ( let i = 0; i < P.length; i += 3 ) {

			const x = P[ i ] - mx, z = P[ i + 2 ] - mz;
			xx += x * x; zz += z * z; xz += x * z;

		}

		const a = 0.5 * Math.atan2( 2 * xz, xx - zz ); // angle of the main axis from x
		const c = Math.cos( - a ), sn = Math.sin( - a );
		for ( let i = 0; i < P.length; i += 3 ) {

			const x = P[ i ], z = P[ i + 2 ];
			P[ i ] = x * c - z * sn;
			P[ i + 2 ] = x * sn + z * c;
			const nx = N[ i ], nz = N[ i + 2 ];
			N[ i ] = nx * c - nz * sn;
			N[ i + 2 ] = nx * sn + nz * c;

		}

	}

	let b = bounds( P );
	const swapXZ = b.size[ 2 ] > b.size[ 0 ];
	const turn = ( x, z ) => {

		let X = x, Z = z;
		if ( swapXZ ) {

			X = z;
			Z = - x;

		}

		if ( cfg.flip ) {

			X = - X;
			Z = - Z;

		}

		return [ X, Z ];

	};

	for ( let i = 0; i < P.length; i += 3 ) {

		[ P[ i ], P[ i + 2 ] ] = turn( P[ i ], P[ i + 2 ] );
		[ N[ i ], N[ i + 2 ] ] = turn( N[ i ], N[ i + 2 ] );

	}

	b = bounds( P );
	const s = cfg.length / b.size[ 0 ];
	const cx = ( b.mn[ 0 ] + b.mx[ 0 ] ) / 2, cz = ( b.mn[ 2 ] + b.mx[ 2 ] ) / 2;
	for ( let i = 0; i < P.length; i += 3 ) {

		P[ i ] = ( P[ i ] - cx ) * s;
		P[ i + 1 ] = ( P[ i + 1 ] - b.mn[ 1 ] ) * s;
		P[ i + 2 ] = ( P[ i + 2 ] - cz ) * s;

	}

	return bounds( P );

}

// texture -> per vertex linear colour (bilinear, wrapped)
function bakeColours( m, img ) {

	const { width: W, height: H, data } = img;
	const lin = ( v ) => Math.pow( v / 255, 2.2 );
	const C = new Float32Array( m.P.length );
	for ( let v = 0; v < m.P.length / 3; v ++ ) {

		let u = m.T[ v * 2 ] % 1, t = m.T[ v * 2 + 1 ] % 1;
		if ( u < 0 ) u += 1;
		if ( t < 0 ) t += 1;
		const x = u * W - 0.5, y = t * H - 0.5, x0 = Math.floor( x ), y0 = Math.floor( y ), fx = x - x0, fy = y - y0;
		for ( let c = 0; c < 3; c ++ ) {

			const px = ( xx, yy ) => data[ ( ( ( yy + H ) % H ) * W + ( ( xx + W ) % W ) ) * 4 + c ];
			const a = px( x0, y0 ) * ( 1 - fx ) + px( x0 + 1, y0 ) * fx, b = px( x0, y0 + 1 ) * ( 1 - fx ) + px( x0 + 1, y0 + 1 ) * fx;
			C[ v * 3 + c ] = lin( a * ( 1 - fy ) + b * fy );

		}

	}

	return C;

}

// weld vertices at the same position (colour and normal averaged), then simplify the connected mesh with
// the colour as an attribute
function simplify( m, target ) {

	const key = new Map(), remap = new Uint32Array( m.P.length / 3 );
	const P = [], N = [], C = [], cnt = [];
	for ( let v = 0; v < remap.length; v ++ ) {

		const k = m.P[ v * 3 ].toFixed( 4 ) + ',' + m.P[ v * 3 + 1 ].toFixed( 4 ) + ',' + m.P[ v * 3 + 2 ].toFixed( 4 );
		let r = key.get( k );
		if ( r === undefined ) {

			r = P.length / 3;
			key.set( k, r );
			P.push( m.P[ v * 3 ], m.P[ v * 3 + 1 ], m.P[ v * 3 + 2 ] );
			N.push( 0, 0, 0 );
			C.push( 0, 0, 0 );
			cnt.push( 0 );

		}

		remap[ v ] = r;
		for ( let c = 0; c < 3; c ++ ) {

			N[ r * 3 + c ] += m.N[ v * 3 + c ];
			C[ r * 3 + c ] += m.C[ v * 3 + c ];

		}

		cnt[ r ] ++;

	}

	for ( let r = 0; r < cnt.length; r ++ ) {

		const l = Math.hypot( N[ r * 3 ], N[ r * 3 + 1 ], N[ r * 3 + 2 ] ) || 1;
		for ( let c = 0; c < 3; c ++ ) {

			N[ r * 3 + c ] /= l;
			C[ r * 3 + c ] /= cnt[ r ];

		}

	}

	let idx = new Uint32Array( m.I.length );
	for ( let i = 0; i < idx.length; i ++ ) idx[ i ] = remap[ m.I[ i ] ];
	const Pf = new Float32Array( P ), Cf = new Float32Array( C );
	const tris = idx.length / 3;
	if ( tris > target ) {

		const [ out, err ] = MeshoptSimplifier.simplifyWithAttributes( idx, Pf, 3, Cf, 3, [ 0.6, 0.6, 0.6 ], null, target * 3, 0.05, [] );
		console.log( `  simplified ${ tris } -> ${ out.length / 3 } triangles (error ${ err.toFixed( 4 ) })` );
		idx = out;

	}

	return { P: Pf, N: new Float32Array( N ), C: Cf, T: new Float32Array( P.length / 3 * 2 ), I: idx };

}

// compact: keep only the referenced vertices
function compact( m ) {

	const map = new Int32Array( m.P.length / 3 ).fill( - 1 );
	const P = [], N = [], T = [], I = new Uint32Array( m.I.length );
	for ( let i = 0; i < m.I.length; i ++ ) {

		const v = m.I[ i ];
		if ( map[ v ] < 0 ) {

			map[ v ] = P.length / 3;
			P.push( m.P[ v * 3 ], m.P[ v * 3 + 1 ], m.P[ v * 3 + 2 ] );
			N.push( m.N[ v * 3 ], m.N[ v * 3 + 1 ], m.N[ v * 3 + 2 ] );
			T.push( m.C[ v * 3 ], m.C[ v * 3 + 1 ], m.C[ v * 3 + 2 ] );

		}

		I[ i ] = map[ v ];

	}

	return { P, N, C: T, I };

}

// thermal zones: tyres at the axles (found from the lowest vertices), the bonnet over the front axle,
// the exhaust low at the rear
function zones( m, size ) {

	const L = size[ 0 ], nv = m.P.length / 3;
	const low = [];
	for ( let v = 0; v < nv; v ++ ) if ( m.P[ v * 3 + 1 ] < 0.12 ) low.push( m.P[ v * 3 ] );
	low.sort( ( a, b ) => a - b );
	const front = low.filter( ( x ) => x > 0 ), rear = low.filter( ( x ) => x < 0 );
	const med = ( a ) => a.length ? a[ Math.floor( a.length / 2 ) ] : 0;
	const axF = front.length ? med( front ) : L * 0.3, axR = rear.length ? med( rear ) : - L * 0.3;
	const Z = new Float32Array( nv );
	for ( let v = 0; v < nv; v ++ ) {

		const x = m.P[ v * 3 ], y = m.P[ v * 3 + 1 ], z = m.P[ v * 3 + 2 ];
		let zone = 0;
		if ( y < 0.8 && ( Math.abs( x - axF ) < 0.42 || Math.abs( x - axR ) < 0.42 ) && Math.abs( z ) > size[ 2 ] * 0.3 ) zone = 3;
		else if ( x > axF - 0.6 && y > 0.6 && y < 1.3 ) zone = 1;
		else if ( x < - L * 0.42 && y < 0.5 && Math.abs( z ) < size[ 2 ] * 0.4 ) zone = 2;
		Z[ v ] = zone;

	}

	return { Z, axles: [ axF, axR ] };

}

function previewPNG( m, file ) {

	// side (x, y) and top (x, z) silhouettes as point clouds, through PowerShell's System.Drawing
	const W = 900, H = 600, s = 140, pts = [];
	for ( let i = 0; i < m.P.length; i += 3 * Math.max( 1, Math.floor( m.P.length / 3 / 60000 ) ) ) {

		pts.push( [ 450 + m.P[ i ] * s, 260 - m.P[ i + 1 ] * s ] );
		pts.push( [ 450 + m.P[ i ] * s, 440 + m.P[ i + 2 ] * s ] );

	}

	const ps = `Add-Type -AssemblyName System.Drawing
$b = New-Object System.Drawing.Bitmap ${ W }, ${ H }
$g = [System.Drawing.Graphics]::FromImage( $b ); $g.Clear( [System.Drawing.Color]::White )
$br = New-Object System.Drawing.SolidBrush( [System.Drawing.Color]::FromArgb( 60, 20, 30, 60 ) )
$f = New-Object System.Drawing.Font( 'Arial', 14 )
$g.DrawString( 'SIDE (front = right)', $f, [System.Drawing.Brushes]::Black, 10, 10 ); $g.DrawString( 'TOP (front = right)', $f, [System.Drawing.Brushes]::Black, 10, 320 )
$pts = @( ${ pts.map( ( p ) => p[ 0 ].toFixed( 0 ) + ',' + p[ 1 ].toFixed( 0 ) ).join( ',' ) } )
for ( $i = 0; $i -lt $pts.Length; $i += 2 ) { $g.FillRectangle( $br, $pts[ $i ], $pts[ $i + 1 ], 1, 1 ) }
$b.Save( '${ file.replace( /'/g, "''" ) }', [System.Drawing.Imaging.ImageFormat]::Png )`;
	const script = path.join( RAW, 'preview.ps1' );
	fs.writeFileSync( script, ps );
	execFileSync( 'powershell', [ '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script ], { stdio: 'inherit' } );

}

await MeshoptSimplifier.ready;
fs.mkdirSync( OUT, { recursive: true } );
fs.mkdirSync( RAW, { recursive: true } );
const verts = [], index = [], models = [], credits = [];
for ( const [ file, cfg ] of Object.entries( MODELS ) ) {

	const src = path.join( SRC, file );
	if ( ! fs.existsSync( src ) ) continue;
	const g = parseGLB( fs.readFileSync( src ) );
	console.log( file );
	let m = bake( g );
	// the albedo (the first material's base colour texture), baked into the vertices
	const mat = g.json.materials[ 0 ], tex = mat.pbrMetallicRoughness.baseColorTexture;
	const img = g.json.images[ g.json.textures[ tex.index ].source ];
	const bv = g.json.bufferViews[ img.bufferView ];
	const bytes = g.bin.slice( bv.byteOffset || 0, ( bv.byteOffset || 0 ) + bv.byteLength );
	m.C = bakeColours( m, jpeg.decode( bytes, { useTArray: true, maxMemoryUsageInMB: 2048 } ) );
	m = compact( simplify( m, cfg.tris ) );
	m = { P: new Float32Array( m.P ), N: new Float32Array( m.N ), C: new Float32Array( m.C ), I: m.I };
	const b = orient( m, cfg );
	console.log( `  ${ b.size.map( ( v ) => v.toFixed( 2 ) ).join( ' x ' ) } m, ${ m.I.length / 3 } triangles` );
	if ( PREVIEW ) {

		previewPNG( m, path.join( RAW, cfg.name + '.png' ) );
		continue;

	}

	const { Z, axles } = zones( m, b.size );
	const v0 = verts.length / 10, i0 = index.length;
	for ( let v = 0; v < m.P.length / 3; v ++ ) verts.push( m.P[ v * 3 ], m.P[ v * 3 + 1 ], m.P[ v * 3 + 2 ], m.N[ v * 3 ], m.N[ v * 3 + 1 ], m.N[ v * 3 + 2 ], m.C[ v * 3 ], m.C[ v * 3 + 1 ], m.C[ v * 3 + 2 ], Z[ v ] );
	for ( const i of m.I ) index.push( v0 + i );
	models.push( { name: cfg.name, kinds: cfg.kinds, vertexStart: v0, vertexCount: verts.length / 10 - v0, indexStart: i0, indexCount: index.length - i0, size: b.size, axles } );
	const ex = g.json.asset.extras || {};
	credits.push( `- ${ ex.title || cfg.name } by ${ ex.author || '?' }, ${ ex.license || '?' }, ${ ex.source || '' }` );

}

if ( ! PREVIEW ) {

	const vb = Buffer.from( new Float32Array( verts ).buffer ), ib = Buffer.from( new Uint32Array( index ).buffer );
	fs.writeFileSync( path.join( OUT, 'cars.bin' ), Buffer.concat( [ vb, ib ] ) );
	fs.writeFileSync( path.join( OUT, 'cars.json' ), JSON.stringify( { vertexFloats: 10, vertexCount: verts.length / 10, indexCount: index.length, indexByteOffset: vb.length, models }, null, '\t' ) + '\n' );
	fs.writeFileSync( path.join( OUT, 'CREDITS.md' ), '# Vehicle models\n\nUsed under their licences (CC-BY 4.0: attribution required).\n\n' + credits.join( '\n' ) + '\n' );
	console.log( `${ models.length } models, ${ index.length / 3 } triangles -> public/models/cars` );

}
