import { Clock } from "./hlc";

/** This device, for stamps: kept across restarts. */
export const DEVICE_ID = (() => {
	const key = "pomodorable.deviceId";
	let id = localStorage.getItem(key);
	if (!id) {
		id = crypto.randomUUID();
		localStorage.setItem(key, id);
	}
	return id;
})();

/** The one clock that stamps this device's edits, in every profile. */
export const clock = new Clock(DEVICE_ID);
