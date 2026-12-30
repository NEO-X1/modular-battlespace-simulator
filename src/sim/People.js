import { Group, Mesh, Vector3 } from '../engine/index.js';
import { loadGLB } from '../engine/loaders/GLTF.js';
import { SkinnedModel } from '../engine/render/Skinning.js';
import { thermalModule, thermalOutput } from '../thermal/Thermal.js';
import { Builder } from '../city/GeoBuilder.js';
import { LAYER } from '../city/CityMaterial.js';

// People on the ground: Microsoft Rocketbox avatars (MIT; tools/people/ converts them to
// public/models/people/*.glb, listed in people.json { men: [], women: [] }), animated on the GPU
// (engine Skinning), each with its own behaviour.
//
//   const people = await People.load( { scene, cityMaterial, graph, rand } )   // null without models
//   const p = people.spawn( { sex: 'm', role: 'fighter' | 'civilian', x, z, y, yaw, behaviour } )
//   people.update( dt )
//
// Behaviours: 'idle' (standing: idle / look-around / nervous clips), 'talk' (gesturing), 'crouch',
// 'walk' / 'run' along a path of points (needs the walk / run clips, else they stand), then a final
// behaviour. Fighters carry a rifle slung across the back and wear darker clothes. Infrared: clothes
// ~303 K, the face and hands ~307 K; the dead cool toward the air over minutes.
// Damage: kill( p, ... ) drops the body; flee( p, from ) runs away from a blast along the streets.

const BASE = ( ( import.meta.env && import.meta.env.BASE_URL ) || '/' ) + 'models/people/';
const IDLE = [ 'idle_neutral_01', 'idle_neutral_02', 'idle_look_around_01', 'idle_waiting_01', 'idle_breathe_01' ];
const TALK = [ 'gestic_talk_neutral_01', 'gestic_talk_excited_01', 'gestic_talk_relaxed_01', 'cell_phone_talk_01' ];
const NERVOUS = [ 'idle_nervous_01', 'idle_look_around_01' ];
const WALK = [ 'walk_neutral_01', 'walk_fast_01' ], RUN = [ 'run_neutral_01', 'run_fast_01' ];
const SPEED = { walk: 1.35, run: 3.6 };
const _v = new Vector3();

export class People {

	static async load( opts ) {

		let list;
		try {

			const r = await fetch( BASE + 'people.json' );
			if ( ! r.ok ) return null;
			list = await r.json();

		} catch {

			return null;

		}

		const load = ( files ) => Promise.all( files.map( ( f ) => loadGLB( BASE + f ).catch( () => null ) ) ).then( ( a ) => a.filter( Boolean ) );
		const [ men, women ] = await Promise.all( [ load( list.men || [] ), load( list.women || [] ) ] );
		if ( ! men.length && ! women.length ) return null;
		return new People( { ...opts, men, women } );

	}

	constructor( { scene, cityMaterial, graph = null, rand, men, women } ) {

		this.scene = scene;
		this.graph = graph;
		this.rand = rand;
		this.gltfs = { m: men.length ? men : women, f: women.length ? women : men };
		this.people = [];
		this.group = new Group();
		this.group.name = 'people';
		scene.add( this.group );
		this.rifleGeo = rifleGeometry();
		this.cityMaterial = cityMaterial;
		this._n = 0;

	}

	// clip names a model has, by kind
	pick( p, list ) {

		const have = list.filter( ( c ) => p.model.clips.has( c ) );
		return have.length ? have[ Math.floor( this.rand() * have.length ) ] : null;

	}

	async spawn( { sex = 'm', role = 'civilian', x, z, y = 0, yaw = 0, behaviour = 'idle', path = null, then = 'idle' } ) {

		const list = this.gltfs[ sex ];
		const gltf = list[ this._n ++ % list.length ];
		const fighter = role === 'fighter';
		const model = await SkinnedModel.create( gltf, {
			materials: ( info ) => ( {
				modules: [ thermalModule ],
				uniforms: { personHeat: [ 'f32', 1 ], personChar: [ 'f32', 0 ] },
				// fighters: dark clothes; everyone a little dustier than the studio scans
				surface: ( info.name === 'body' ? ( fighter ? '\ts.albedo = s.albedo * vec3f( 0.36, 0.35, 0.33 );\n' : '\ts.albedo = s.albedo * 0.85;\n' ) : '' ) +
					'\ts.albedo = mix( s.albedo, vec3f( 0.035, 0.03, 0.028 ), mat.personChar );\n',
			} ),
		} );
		for ( const m of model.materials ) {

			const skin = /head/.test( m.name );
			m.output = thermalOutput( '6', `Ts = mix( Ts, ${ skin ? '307.0' : '303.5' }, 0.9 * mat.personHeat );` );

		}

		const p = {
			model, group: model.group, position: model.group.position, len: 0.8, sex, role, hostile: fighter, alive: true,
			behaviour, path, then, pathI: 0, speed: 0, yaw, heat: 1, clip: null, clipT: 0, rifle: null, fall: 0,
		};
		p.group.position.set( x, y, z );
		p.group.rotation.y = yaw;
		this.group.add( p.group );
		if ( fighter ) {

			p.rifle = new Mesh( this.rifleGeo, this.cityMaterial );
			p.rifle.castShadow = true;
			p.rifle.rotation.order = 'YXZ';
			this.group.add( p.rifle );

		}

		this.setBehaviour( p, behaviour, path, then );
		model.update( this.rand() * 2 );
		this.people.push( p );
		return p;

	}

	play( p, list, fade = 0.4 ) {

		const c = this.pick( p, list );
		if ( ! c || c === p.clip ) return !! c;
		p.clip = c;
		p.model.play( c, { fade, from: this.rand() * p.model.clipDuration( c ) } );
		return true;

	}

	setBehaviour( p, b, path = null, then = 'idle' ) {

		p.behaviour = b;
		p.then = then;
		if ( path ) {

			p.path = path;
			p.pathI = 0;

		}

		p.clipT = 4 + this.rand() * 6;
		if ( b === 'walk' || b === 'run' ) {

			// no locomotion clips: they stay where they are
			if ( ! this.play( p, b === 'walk' ? WALK : RUN, 0.3 ) ) {

				p.behaviour = 'idle';
				this.play( p, IDLE );

			}

		} else if ( b === 'talk' ) this.play( p, TALK );
		else if ( b === 'crouch' ) this.play( p, [ 'crouch_idle' ] ) || this.play( p, IDLE );
		else if ( b === 'nervous' ) this.play( p, NERVOUS );
		else this.play( p, IDLE );

	}

	// walk / run to a point (along the street network when there is one)
	goTo( p, x, z, mode = 'walk', then = 'idle' ) {

		const path = this.route( p.position.x, p.position.z, x, z );
		this.setBehaviour( p, mode, path, then );

	}

	// a few street nodes toward the destination (greedy), or straight there
	route( x0, z0, x1, z1 ) {

		if ( ! this.graph ) return [ new Vector3( x1, 0, z1 ) ];
		let best = null, bd = 60;
		for ( const n of this.graph.nodes.values() ) {

			const d = Math.hypot( n.x - x0, n.z - z0 );
			if ( d < bd && n.out.length ) {

				bd = d;
				best = n;

			}

		}

		if ( ! best ) return [ new Vector3( x1, 0, z1 ) ];
		const pts = [ new Vector3( best.x, 0, best.z ) ];
		let at = best;
		for ( let k = 0; k < 6; k ++ ) {

			const next = at.out.reduce( ( a, b ) => Math.hypot( b.x - x1, b.z - z1 ) < Math.hypot( a.x - x1, a.z - z1 ) ? b : a, at.out[ 0 ] );
			if ( Math.hypot( next.x - x1, next.z - z1 ) >= Math.hypot( at.x - x1, at.z - z1 ) ) break;
			pts.push( new Vector3( next.x, 0, next.z ) );
			at = next;

		}

		pts.push( new Vector3( x1, 0, z1 ) );
		return pts;

	}

	// run from a blast: away from it, along the streets, 50-120 m
	flee( p, fromX, fromZ ) {

		if ( ! p.alive ) return;
		const dx = p.position.x - fromX, dz = p.position.z - fromZ, d = Math.hypot( dx, dz ) || 1;
		const r = 50 + this.rand() * 70, a = Math.atan2( dz, dx ) + ( this.rand() - 0.5 ) * 0.8;
		this.goTo( p, p.position.x + Math.cos( a ) * r, p.position.z + Math.sin( a ) * r, 'run', this.rand() < 0.5 ? 'crouch' : 'nervous' );
		p.fled = true;
		void d;

	}

	// down where they stood (thrown a little away from the blast); near the centre nothing is left
	kill( p, fromX, fromZ, dist ) {

		if ( ! p.alive ) return false;
		p.alive = false;
		p.behaviour = 'dead';
		p.base = p.position.y; // the street or the roof they were on
		let dx = p.position.x - fromX, dz = p.position.z - fromZ, d = Math.hypot( dx, dz );
		if ( d < 0.05 ) {

			const a = this.rand() * 6.283;
			dx = Math.cos( a );
			dz = Math.sin( a );
			d = 1;

		}

		dx /= d;
		dz /= d;
		p.model.hold();
		p.group.rotation.y = Math.atan2( dx, dz ) + ( this.rand() - 0.5 ) * 1.2;
		p.back = this.rand() < 0.5; // on the back or face down
		p.twist = ( this.rand() - 0.5 ) * 0.5;
		if ( dist < 5 ) {

			// close to the blast: thrown (a short flight, less on a roof), tumbling, burnt
			const roof = p.base > 1, v = roof ? 3 + this.rand() * 2 : 5 + this.rand() * 5 - dist;
			p.fly = { vx: dx * v, vz: dz * v, vy: 2.5 + this.rand() * 2.5 };
			p.char = 0.55 + this.rand() * 0.35;
			p.heat = 1.25; // briefly hotter than a living body on the thermal camera

		} else {

			p.position.x += dx * Math.min( 1.5, 8 / dist );
			p.position.z += dz * Math.min( 1.5, 8 / dist );
			p.char = dist < 9 ? 0.25 * this.rand() : 0;

		}

		p.fall = 0.001;
		for ( const m of p.model.materials ) m.uniforms.personChar.value = p.char;
		return true;

	}

	update( dt ) {

		for ( const p of this.people ) {

			if ( p.shop && p.alive && ! p.fled ) {

				const visit = p.shop;
				if ( visit.phase === 'outside' && ( visit.wait -= dt ) <= 0 ) {

					this.setBehaviour( p, 'walk', visit.path.slice( 1 ) );
					visit.phase = 'entering';
					if ( p.behaviour !== 'walk' ) p.shop = null;

				} else if ( visit.phase === 'entering' && p.behaviour === 'idle' ) {

					p.group.visible = false;
					visit.phase = 'inside';
					visit.wait = 12 + this.rand() * 20;

				} else if ( visit.phase === 'inside' && ( visit.wait -= dt ) <= 0 ) {

					p.group.visible = true;
					this.setBehaviour( p, 'walk', [ visit.path[ 1 ], visit.path[ 0 ] ] );
					p.shop = null;

				}

			}
			if ( ! p.group.visible ) continue;
			if ( p.behaviour === 'dead' ) {

				// thrown: ballistic until they land (tumbling), then down
				if ( p.fly ) {

					const f = p.fly;
					f.vy -= 9.8 * dt;
					p.position.x += f.vx * dt;
					p.position.z += f.vz * dt;
					p.position.y += f.vy * dt;
					p.fall = Math.min( 0.95, p.fall + dt * 3 );
					p.group.rotation.x = ( p.back ? - 1 : 1 ) * p.fall * Math.PI / 2;
					if ( p.position.y <= p.base + 0.12 ) {

						p.position.y = p.base + 0.12;
						p.fly = null;
						p.fall = 1;

					}

				}

				// falling over (once), then lying still and cooling
				else if ( p.fall > 0 && p.fall < 1 ) {

					p.fall = Math.min( 1, p.fall + dt * 2.2 );
					p.group.position.y = p.base + 0.12 * p.fall;

				}

				if ( ! p.fly && p.fall > 0 ) {

					p.group.rotation.x = ( p.back ? - 1 : 1 ) * p.fall * p.fall * Math.PI / 2;
					p.group.rotation.z = p.twist * p.fall;

				}

				p.heat = Math.max( 0.35, p.heat - dt / ( p.heat > 1 ? 40 : 600 ) );
				for ( const m of p.model.materials ) m.uniforms.personHeat.value = p.heat;
				this.placeRifle( p );
				continue;

			}

			// moving along the path
			if ( p.behaviour === 'walk' || p.behaviour === 'run' ) {

				const target = p.path && p.path[ p.pathI ];
				if ( ! target ) this.setBehaviour( p, p.then );
				else {

					const dx = target.x - p.position.x, dz = target.z - p.position.z, d = Math.hypot( dx, dz );
					const v = SPEED[ p.behaviour ];
					if ( d < 0.6 ) p.pathI ++;
					else {

						const step = Math.min( d, v * dt );
						p.position.x += dx / d * step;
						p.position.z += dz / d * step;
						const want = Math.atan2( dx, dz );
						let dy = want - p.yaw;
						dy = Math.atan2( Math.sin( dy ), Math.cos( dy ) );
						p.yaw += dy * Math.min( 1, dt * 6 );
						p.group.rotation.y = p.yaw;

					}

				}

			} else {

				// standing: a new clip now and then
				p.clipT -= dt;
				if ( p.clipT <= 0 ) {

					p.clipT = 5 + this.rand() * 8;
					if ( p.behaviour === 'talk' ) this.play( p, this.rand() < 0.7 ? TALK : IDLE );
					else if ( p.behaviour === 'nervous' ) this.play( p, NERVOUS );
					else if ( p.behaviour === 'idle' ) this.play( p, IDLE );

				}

			}

			p.model.update( dt );
			this.placeRifle( p );

		}

	}

	// slung across the back: at the upper spine, diagonal (barrel up over the right shoulder)
	placeRifle( p ) {

		if ( ! p.rifle ) return;
		p.rifle.visible = p.group.visible;
		const s = p.model.nodeWorld( 'Bip01 Spine2', _v ) || _v.set( 0, 1.3, 0 );
		const y = p.group.rotation.y, c = Math.cos( y ), sn = Math.sin( y );
		if ( p.behaviour === 'dead' ) {

			// dropped beside the body
			p.rifle.position.set( p.position.x + c * 0.5, ( p.base || 0 ) + 0.05, p.position.z - sn * 0.5 );
			p.rifle.rotation.set( 0, y + 1.2, Math.PI / 2 );
			return;

		}

		// spine (model space, facing +z) -> world; 0.14 m behind the back
		const lx = s.x, lz = s.z - 0.16;
		p.rifle.position.set( p.position.x + lx * c + lz * sn, p.position.y + s.y, p.position.z - lx * sn + lz * c );
		p.rifle.rotation.set( 0, y + Math.PI / 2, 0.75 );

	}

	near( x, z, r ) {

		return this.people.filter( ( p ) => p.group.visible && Math.hypot( p.position.x - x, p.position.z - z ) < r );

	}

}

// an AK-pattern rifle, 0.88 m, along local x (muzzle at +x): stock, receiver, curved magazine, barrel,
// handguard, front sight
function rifleGeometry() {

	const B = new Builder();
	const metal = { tint: [ 0.1, 0.1, 0.1 ], data: [ LAYER.PAINT, 3, 0.5, 0 ] };
	const wood = { tint: [ 0.32, 0.18, 0.08 ], data: [ LAYER.PAINT, 4, 0.5, 0 ] };
	B.box( 'city', - 0.32, - 0.02, 0, 0.26, 0.07, 0.04, { rz: - 0.12, ...wood } );
	B.box( 'city', - 0.06, 0, 0, 0.3, 0.07, 0.05, metal );
	B.box( 'city', - 0.03, - 0.09, 0, 0.06, 0.13, 0.03, { rz: 0.35, ...metal } );
	B.box( 'city', - 0.13, - 0.07, 0, 0.04, 0.09, 0.035, { rz: - 0.3, ...wood } );
	B.box( 'city', 0.15, 0, 0, 0.14, 0.05, 0.045, wood );
	B.rod( 'city', [ 0.08, 0.01, 0 ], [ 0.56, 0.01, 0 ], 0.009, 0.009, { segs: 6, ...metal } );
	B.box( 'city', 0.42, 0.04, 0, 0.02, 0.04, 0.01, metal );
	return B.batches.city.build();

}
