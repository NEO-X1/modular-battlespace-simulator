// A wheel notch is one step. A touchpad usually sends a stream of small
// pixel deltas, then a tail of momentum events after the fingers lift.
export class ZoomWheel {

	step( { deltaY, deltaMode, timeStamp } ) {

		if ( ! deltaY ) return 0;
		const dir = - Math.sign( deltaY );
		const amount = Math.abs( deltaY );
		const fresh = dir !== this.direction || timeStamp - this.last > 150;
		if ( fresh ) {

			this.distance = 0;
			this.direction = dir;
			this.notch = amount >= 32 ? amount : 0;

		}
		this.last = timeStamp;
		// Equal-sized notches may arrive in rapid succession. A gesture that
		// starts with small deltas stays grouped even if it accelerates.
		if ( deltaMode || amount === this.notch ) {

			this.distance = 32;
			return dir;

		}
		const previous = this.distance;
		this.distance += amount;
		return previous < 32 && this.distance >= 32 ? dir : 0;

	}

}
