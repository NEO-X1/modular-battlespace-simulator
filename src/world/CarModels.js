// Real vehicle models (assets/cars, converted by tools/convert-cars.mjs; credits in
// public/models/cars/CREDITS.md). Their textures are baked into vertex colours by the converter.
//   const cars = await loadCars()   // null when none were converted
//   cars.models: [ { name, kinds, vertexStart, vertexCount, indexStart, indexCount, size, axles } ]
//   vertex: position (3), normal (3), linear colour (3), thermal zone (1)

const BASE = ( ( import.meta.env && import.meta.env.BASE_URL ) || '/' ) + 'models/cars/';

// the technical's gun mount on the bed floor (x along the car, y), per model
export const BED = { hilux: { x: - 1.5, y: 0.8 }, hilux_old: { x: - 1.2, y: 0.8 } };

export async function loadCars() {

	let info;
	try {

		const r = await fetch( BASE + 'cars.json' );
		if ( ! r.ok ) return null;
		info = await r.json();

	} catch {

		return null;

	}

	if ( ! info.models.length ) return null;
	const bin = await ( await fetch( BASE + 'cars.bin' ) ).arrayBuffer();
	const verts = new Float32Array( bin, 0, info.vertexCount * info.vertexFloats );
	const index = new Uint32Array( bin, info.indexByteOffset, info.indexCount );
	const byKind = {};
	for ( const m of info.models ) for ( const k of m.kinds ) ( byKind[ k ] || ( byKind[ k ] = [] ) ).push( m );
	return { info, verts, index, models: info.models, byKind };

}
