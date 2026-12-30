export const weatherModes = { dynamic: 'Dynamic', clear: 'Clear', rain: 'Rain', fog: 'Fog', dust: 'Dust storm' };

const clamp = v => Math.max( 0, Math.min( 1, v ) );
const wave = t => 0.5 - 0.5 * Math.cos( t );

// A front passes through the district over several minutes. Keep its clock
// independent of the mission random stream, and freeze it on pause.
export class Weather {

	constructor( mode ) {

		this.mode = Object.hasOwn( weatherModes, mode ) ? mode : 'dynamic';
		this.wet = 0;

	}

	update( t, dt, city, hour ) {

		const humid = city.look.palms > 0.5;
		const pulse = wave( 0.041 * t + city.lat * 0.3 );
		const gust = Math.sin( t * 0.31 ) * 0.5 + Math.sin( t * 0.107 ) * 0.5;
		const dynamic = this.mode === 'dynamic';
		const intensity = 0.77 + 0.23 * pulse;
		const front = clamp( 1.5 * pulse - 0.48 );
		const morning = Math.exp( - ( ( hour - 6 ) ** 2 ) / 5 );
		this.rain = this.mode === 'rain' ? intensity : dynamic && humid ? front * 0.8 : 0;
		this.dust = this.mode === 'dust' ? intensity : dynamic && ! humid ? front * 0.6 * ( 1 - morning ) : 0;
		this.fog = this.mode === 'fog' ? intensity : dynamic ? morning * front * 0.7 : 0;
		this.cloud = clamp( ( this.mode === 'clear' ? 0.08 : 0.24 + pulse * 0.28 ) + this.rain * 0.65 + this.fog * 0.32 );
		this.wind = Math.max( 1, 4.5 + 2 * gust + this.dust * 12 + this.rain * 6 - this.fog * 3 );
		this.obscurity = 0.86 * this.fog + 0.62 * this.dust + 0.4 * this.rain;
		this.haze = 0.85 + this.obscurity * 5.5 + this.cloud;
		this.label = this.rain > 0.16 ? 'Rain' : this.dust > 0.14 ? 'Dust' : this.fog > 0.16 ? 'Fog' : this.cloud > 0.3 ? 'Cloudy' : 'Clear';
		// Wet roads dry gradually after a shower.
		const target = clamp( this.rain * 1.35 + this.fog * 0.22 );
		this.wet += ( target - this.wet ) * ( this.started ? 1 - Math.exp( -dt / ( target > this.wet ? 5 : 42 ) ) : 1 );
		this.started = true;

	}

}
