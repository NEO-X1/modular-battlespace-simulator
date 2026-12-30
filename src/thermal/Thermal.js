import { ShaderModule, UniformBlock } from '../engine/gpu/Shader.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { Vector3 } from '../engine/math/index.js';

// Long-wave infrared (8-12 um) rendering for the MTS-B's IR channel.
//
// Every lit material can render either the visible scene (EO) or apparent thermal radiance (IR); the
// switch is `thermal.mode` (uniform, no recompile). In IR a surface's colour is
//
//   L = tau * ( eps * B( Ts ) + ( 1 - eps ) * B( Tenv ) ) + ( 1 - tau ) * B( Tpath )
//
// with B the band radiance (Planck at 10 um, normalised to 1 at 300 K), eps the emissivity of its
// material class, Tenv what it reflects (the cold sky above, the surroundings at the horizon), tau the
// slant path transmittance and Tpath the air along it.
//
// Surface temperature Ts: air temperature + solar heating - radiative cooling. Solar heating uses the
// sun's direction averaged over the last hours with an exponential memory (`sunHist`, CPU side: thermal
// mass makes walls lag the sun, west walls stay warm after sunset), times the solar absorptance (dark
// surfaces heat more), with the current sun shadow blended in partly (thermal shadows fade slowly
// rather than following the shadow edge). Cooling to the sky: surfaces facing up lose heat to the cold
// clear sky (roofs and cars go cold at night, metal fastest).
//
// Material classes (vec4: emissivity, absorptance scale, heating K per unit sun, sky cooling K):
//   thClass( id ): 0 masonry / concrete, 1 asphalt, 2 dirt, 3 rubble, 4 bare / rusty metal,
//   5 painted metal, 6 fabric, 7 glass, 8 vegetation
//
// WGSL (thermalModule):
//   fn thB( T: f32 ) -> f32                          band radiance, 1 at 300 K
//   fn thSurfaceT( P, N, cls: vec4f, absorb ) -> f32  surface temperature (K)
//   fn thApparent( P, N, Ts, eps ) -> f32             radiance at the sensor (path included)
//   fn thSky( dir: vec3f ) -> f32                     sky radiance in a direction
//   fn thClass( id: i32 ) -> vec4f

export const TH = { MASONRY: 0, ASPHALT: 1, DIRT: 2, RUBBLE: 3, METAL: 4, PAINTED: 5, FABRIC: 6, GLASS: 7, VEGETATION: 8 };

const uniforms = new UniformBlock( 'ThermalParams', {
	mode: [ 'f32', 1 ], // 0 EO, 1 IR
	airK: [ 'f32', 288 ], // air temperature at the ground (K)
	skyK: [ 'f32', 238 ], // effective clear-sky zenith temperature (K)
	cloud: [ 'f32', 0.3 ], // cloud cover (warms the sky, cuts the cooling)
	drift: [ 'vec3f', new Vector3() ], // integrated horizontal cloud displacement
	sunHist: [ 'vec3f', new Vector3() ], // sun direction x strength, averaged with the thermal memory
	sunNow: [ 'f32', 0 ], // current solar strength (0 at night)
	extinction: [ 'f32', 1 / 14000 ], // LWIR extinction (1/m)
	debug: [ 'f32', 0 ], // 1: every surface outputs the same radiance (pipeline checks)
}, { label: 'thermal' } );

export const thermalModule = new ShaderModule( {
	name: 'thermal',
	// no shadowModule dependency: material modules are in the shadow (depth) pass too, which must not
	// bind the shadow map it renders; the main pass has sunShadowHard from the lighting
	deps: [ commonModule ],
	uniforms,
	uniformName: 'thermal',
	code: /* wgsl */`
fn thB( T: f32 ) -> f32 { return 120.0 / ( exp( 1438.8 / max( T, 50.0 ) ) - 1.0 ); }

fn thClass( id: i32 ) -> vec4f {
	switch ( id ) {
		case 1: { return vec4f( 0.95, 1.0, 26.0, 4.0 ); }   // asphalt: dark, heavy, keeps its heat
		case 2: { return vec4f( 0.93, 0.9, 22.0, 7.0 ); }   // dry dirt
		case 3: { return vec4f( 0.93, 0.85, 16.0, 6.0 ); }  // rubble
		case 4: { return vec4f( 0.55, 0.9, 30.0, 11.0 ); }  // bare / rusty metal: thin, fast, reflective
		case 5: { return vec4f( 0.9, 0.85, 26.0, 10.0 ); }  // painted metal
		case 6: { return vec4f( 0.9, 0.8, 15.0, 5.0 ); }    // fabric, sandbags
		case 7: { return vec4f( 0.84, 0.3, 8.0, 6.0 ); }    // glass
		case 8: { return vec4f( 0.97, 0.4, 4.0, 3.0 ); }    // vegetation (evaporative: near air temp)
		default: { return vec4f( 0.92, 0.85, 18.0, 6.0 ); } // concrete, plaster, stone
	}
}

// slant path transmittance to P
fn thTau( P: vec3f ) -> f32 { return exp( - length( P - frame.cameraPos ) * thermal.extinction ); }

fn thSky( dir: vec3f ) -> f32 {
	let el = sat( dir.y );
	let clearT = mix( thermal.airK - 4.0, thermal.skyK, pow( el, 0.35 ) );
	return thB( mix( clearT, thermal.airK - 12.0, thermal.cloud * 0.8 ) );
}

// cls: thClass; absorb: solar absorptance of the surface colour (1 - albedo)
fn thSurfaceT( P: vec3f, N: vec3f, cls: vec4f, absorb: f32 ) -> f32 {
#if PASS_MAIN && !NO_SUN_SHADOW
	let shadowNow = sunShadowHard( P + N * 0.15 );
#else
	let shadowNow = 1.0;
#endif
	let lit = mix( 1.0, shadowNow, 0.7 * sat( thermal.sunNow * 4.0 ) );
	let hist = max( dot( N, thermal.sunHist ), 0.0 );
	let now = max( dot( N, frame.sunDir ), 0.0 ) * thermal.sunNow * mix( 1.0, shadowNow, sat( thermal.sunNow * 4.0 ) );
	let heat = ( hist * lit * 0.75 + now * 0.25 ) * cls.z * absorb * cls.y;
	let up = sat( N.y );
	let cool = cls.w * up * ( 1.0 - thermal.cloud * 0.7 ) * ( 1.0 - 0.6 * thermal.sunNow );
	return thermal.airK + heat - cool;
}

fn thApparent( P: vec3f, N: vec3f, Ts: f32, eps: f32 ) -> f32 {
	let V = normalize( P - frame.cameraPos );
	let R = reflect( V, N );
	// what the surface reflects: the sky above the horizon, warm surroundings below
	let env = select( thB( thermal.airK + 1.0 ), thSky( R ), R.y > 0.0 );
	// emissivity drops at grazing angles (dielectrics)
	let cosV = sat( dot( - V, N ) );
	let e = eps * ( 1.0 - pow( 1.0 - cosV, 5.0 ) * 0.35 );
	let surf = e * thB( Ts ) + ( 1.0 - e ) * env;
	let tau = thTau( P );
	return surf * tau + thB( thermal.airK - 3.0 ) * ( 1.0 - tau );
}
`,
} );

// CPU side
export const Thermal = {
	uniforms,
	module: thermalModule,
	fields: uniforms.fields,
	// the theatre's air: daily mean (K) and half the daily swing (Theatres.js)
	climate: { base: 287, amp: 7 },

	// hours: time of day; sunDirAt( hours ) -> Vector3 (y up); cloud 0..1
	update( hours, sunDirAt, cloud = 0.3 ) {

		const U = uniforms.fields;
		// air temperature: the theatre's daily swing, warmest mid afternoon
		U.airK.value = this.climate.base + this.climate.amp * Math.cos( ( hours - 15 ) / 24 * Math.PI * 2 );
		U.skyK.value = U.airK.value - 50;
		U.cloud.value = cloud;
		// thermal memory: the sun over the last ~9 hours, weighted by exp( -age / 3 h )
		const h = U.sunHist.value.set( 0, 0, 0 );
		let wsum = 0;
		for ( let k = 0; k <= 36; k ++ ) {

			const age = k * 0.25;
			const w = Math.exp( - age / 3 );
			const d = sunDirAt( ( hours - age + 24 ) % 24 );
			wsum += w;
			if ( d.y <= 0 ) continue;
			// weaker through more air near the horizon
			const s = Math.pow( d.y, 0.3 );
			h.x += d.x * s * w; h.y += d.y * s * w; h.z += d.z * s * w;

		}

		h.multiplyScalar( 1 / wsum );
		const now = sunDirAt( hours );
		U.sunNow.value = now.y > 0 ? Math.pow( now.y, 0.3 ) : 0;

	},

};

// IR output snippet for a material: `classExpr` (WGSL i32) picks the class; the solar absorptance
// comes from the shaded albedo; `extra` may adjust Ts (heat sources).
export function thermalOutput( classExpr = '0', extra = '' ) {

	return /* wgsl */`
	if ( thermal.mode > 0.5 ) {
		let cls = thClass( ${ classExpr } );
		let absorb = sat( 1.0 - luminance( s.albedo ) * 1.1 );
		var Ts = thSurfaceT( in.P, s.normal, cls, absorb );
		${ extra }
		var L = thApparent( in.P, s.normal, Ts, cls.x );
		if ( thermal.debug > 0.5 ) { L = 1.0; }
		r.color = vec4f( L, L, L, 1.0 );
	}
`;

}
