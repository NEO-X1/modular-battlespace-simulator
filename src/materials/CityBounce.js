import { ShaderModule } from '../engine/gpu/Shader.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { SceneLighting, shadowModule } from '../engine/render/wgsl/lighting.js';

// Sunlight bounced off the street (one diffuse bounce): the sunlit asphalt and pavement light the
// shaded sides of the houses, balcony undersides, the insides of window reveals and the wrecks.
// Tidewater baked this over its terrain (GroundBounce); the city is flat, so the ground the receiver
// sees is looked up directly: the sun shadow map at the ground a few metres in front of the receiver
// says whether that patch is lit.
//
// Installed as the `bounce` lighting hook (fn hookBounce( P, N ) -> vec3f, irradiance / PI): sun colour x
// ground albedo x cos(sun) x lower-hemisphere view factor of N ((1 - N.y) / 2), fading with height
// (the street is a smaller part of what a high wall sees).
const ALBEDO = 0.18; // asphalt / concrete, minus the environment map's own dark ground

export const cityBounceModule = new ShaderModule( {
	name: 'city-bounce',
	deps: [ commonModule, shadowModule ],
	code: /* wgsl */`
fn hookBounce( P: vec3f, N: vec3f ) -> vec3f {
	let down = sat( ( 1.0 - N.y ) * 0.5 );
	if ( down < 0.02 ) { return vec3f( 0.0 ); }
	// the patch of ground the receiver sees, averaged over a few metres: one hard lookup snaps to a
	// shadow texel, and from far away (large texels) neighbouring pixels flipped in visible blocks
	let g = vec3f( P.x + N.x * 2.5, 0.05, P.z + N.z * 2.5 );
	let lit = ( sunShadowHard( g + vec3f( 1.2, 0.0, 0.4 ) ) + sunShadowHard( g + vec3f( -0.4, 0.0, 1.2 ) )
		+ sunShadowHard( g + vec3f( -1.2, 0.0, -0.4 ) ) + sunShadowHard( g + vec3f( 0.4, 0.0, -1.2 ) ) ) * 0.25;
	let fade = 0.35 + 0.65 * exp( - max( P.y, 0.0 ) / 14.0 );
	// the street reflects the sky's light too (fills balcony undersides and the shaded sides)
	let sky = frame.skyIrradiance * ( 0.32 * down * fade );
	return sky + frame.sunColor * ( max( frame.sunDir.y, 0.0 ) * ${ ALBEDO } * lit * down * fade / PI );
}
`,
} );

export function installCityBounce() {

	SceneLighting.set( 'bounce', cityBounceModule );

}
