// The aircraft. The sim (Sensor.js) flies each one its own way; the sortie (Strike.js) arms it; the HUD is the
// aircraft's own sensor display (`hud`: Hud.js for the Reaper's MTS-B, ApacheHud.js for the Apache's TADS).
//
//   flight   'orbit': a wide orbit around the area (orbit R, alt, speed);
//            'helo': the pilot orbits (R, alt, speed, turnR), turns in for a firing run when asked
//            (Sensor.runIn), breaks off at minR and re-enters the orbit round the target
//   fovs     the sensor's field of view steps per sensor (IR / EO, horizontal degrees, widest first), their
//            names
//   gimbal   the sensor's azimuth limit from the nose (deg), null: none (the Reaper's ball looks anywhere)
//   loadout  [ weapon id (Weapons.js), count ]
//   monoTV   the day TV is monochrome
export const MQ9 = {
	id: 'mq9', name: 'MQ-9A REAPER', short: 'MQ-9A', callsign: 'REAPER 41', pod: 'MTS-B', hud: 'mts', flight: 'orbit',
	desc: 'Operate the MTS-B from a remote ground station as the Reaper circles at 15,000 ft. Press Z on larger screens to switch between the station and full video.',
	orbit: { R: 4000, alt: 4500, speed: 75 },
	fovs: { IR: [ 18, 5, 1.2, 0.45 ], EO: [ 18, 5, 1.2, 0.45 ] }, fovNames: { IR: [ 'WFOV', 'MFOV', 'NAR', 'VNAR' ], EO: [ 'WFOV', 'MFOV', 'NAR', 'VNAR' ] },
	gimbal: null,
	loadout: [ [ 'HF', 4 ], [ 'GBU12', 1 ], [ 'GBU38', 1 ] ],
};

// AH-64E: the copilot-gunner in the front seat, on the TADS at the TEDAC display. The pilot flies.
export const AH64 = {
	id: 'ah64', name: 'AH-64E APACHE', short: 'AH-64E', callsign: 'SABER 26', pod: 'M-TADS', hud: 'tads', flight: 'helo',
	desc: 'Attack helicopter, 1,500 ft, two kilometres out. You are the copilot-gunner in the front seat, on the TADS. Buildings mask a low line of sight; the pilot turns in for each shot.',
	orbit: { R: 2000, alt: 460, speed: 40, turnR: 320, minR: 900 },
	// FLIR wide / medium / narrow / zoom; day TV wide / narrow / zoom
	fovs: { IR: [ 50, 10.1, 3.1, 1.6 ], EO: [ 4, 0.9, 0.45 ] }, fovNames: { IR: [ 'W', 'M', 'N', 'Z' ], EO: [ 'W', 'N', 'Z' ] },
	gimbal: 120, monoTV: true,
	loadout: [ [ 'HF', 8 ], [ 'M230', 1200 ] ],
	bursts: [ 10, 20, 50, 100 ],
};

export const PLATFORMS = { mq9: MQ9, ah64: AH64 };
