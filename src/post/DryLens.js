import { ShaderModule, UniformBlock } from '../engine/gpu/Shader.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { Matrix4, Vector3, Vector4 } from '../engine/math/index.js';

// The post chain's lens without water: Tidewater's Underwater (the medium at the lens, the waterline
// composite) for a world with no sea. PostFX and AirHaze consume its interface: the camera uniforms
// (`underwaterParams`: camWorld, camPos, proj = p00, p11, near, far), the view-ray helpers, a medium
// that is always air, and a composite that passes the lit scene through.
//
// WGSL (this.module, prefix `underwater`, same names as post/Underwater.js):
//   fn underwaterViewZ( d: f32 ) -> f32            reversed-Z depth -> view Z (negative)
//   fn underwaterViewRay( uv: vec2f ) -> vec3f     view-space ray (z = -1)
//   fn underwaterWorldDir( uv: vec2f ) -> vec3f
//   fn underwaterMedium( uv: vec2f ) -> f32        0: the lens is always in air
//   fn underwaterComposite( uv, pixel ) -> vec4f   (compositeModule) postSceneSample( uv ), defined by the
//                                                  pass using it
export class DryLens {

	constructor() {

		this.mediumTexture = null; // set by the post chain (unused: there is no water)
		this.uniforms = new UniformBlock( 'UnderwaterParams', {
			camWorld: [ 'mat4x4f', new Matrix4() ],
			camPos: [ 'vec3f', new Vector3() ],
			lensDistance: [ 'f32', 0.1 ],
			proj: [ 'vec4f', new Vector4( 1, 1, 0.1, 1000 ) ],
		}, { label: 'lens' } );
		const U = this.uniforms.fields;
		this.camWorld = U.camWorld;
		this.camPos = U.camPos;
		this.lensDistance = U.lensDistance;
		this.proj = U.proj;
		this._module = null;
		this._compositeModule = null;

	}

	updateCamera( camera ) {

		camera.updateMatrixWorld();
		this.camPos.value.setFromMatrixPosition( camera.matrixWorld );
		this.camWorld.value.copy( camera.matrixWorld );
		const e = camera.projectionMatrix.elements;
		this.proj.value.set( e[ 0 ], e[ 5 ], camera.near, camera.far );
		this.lensDistance.value = camera.near;

	}

	get module() {

		return this._module || ( this._module = new ShaderModule( {
			name: 'underwater',
			deps: [ commonModule ],
			uniforms: this.uniforms,
			uniformName: 'underwaterParams',
			code: /* wgsl */`
fn underwaterViewZ( d: f32 ) -> f32 {
	let n = underwaterParams.proj.z; let f = underwaterParams.proj.w;
	return n * f / ( ( n - f ) * d - n );
}

fn underwaterViewRay( uv: vec2f ) -> vec3f {
	let ndc = vec2f( uv.x * 2.0 - 1.0, ( 1.0 - uv.y ) * 2.0 - 1.0 );
	return vec3f( ndc.x / underwaterParams.proj.x, ndc.y / underwaterParams.proj.y, -1.0 );
}

fn underwaterWorldDir( uv: vec2f ) -> vec3f {
	return normalize( ( underwaterParams.camWorld * vec4f( underwaterViewRay( uv ), 0.0 ) ).xyz );
}

fn underwaterMedium( uv: vec2f ) -> f32 { return 0.0; }
`,
		} ) );

	}

	get compositeModule() {

		return this._compositeModule || ( this._compositeModule = new ShaderModule( {
			name: 'underwater-composite',
			deps: [ this.module ],
			code: 'fn underwaterComposite( uv: vec2f, pixel: vec2f ) -> vec4f { return vec4f( postSceneSample( uv ), 1.0 ); }',
		} ) );

	}

}
