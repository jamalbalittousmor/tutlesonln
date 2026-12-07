import * as THREE from 'three';
// Near cover must not ask the barrel to converge behind its own muzzle. The UI
// still displays the real obstruction; only the steering target gets a near plane.
export function steeringPoint(origin, direction, hitPoint, pivot, muzzleReach, out = new THREE.Vector3()) {
  const depth = hitPoint ? new THREE.Vector3().subVectors(hitPoint, origin).dot(direction) : 1500;
  const minDepth = new THREE.Vector3().subVectors(pivot, origin).dot(direction) + Math.max(4, muzzleReach + 2);
  return out.copy(origin).addScaledVector(direction, Math.max(minDepth, depth));
}
export function barrelAngles(target, muzzle, hullRotation) {
  const delta = target.clone().sub(muzzle);
  const yaw = Math.atan2(-delta.x, -delta.z);
  delta.applyQuaternion(hullRotation.clone().invert());
  // Use horizontal distance, not dot(current turret forward). When the turret is
  // still turning that dot can be negative and used to pitch the gun into the sky.
  return { yaw, pitch: Math.atan2(delta.y, Math.max(.001, Math.hypot(delta.x, delta.z))) };
}
