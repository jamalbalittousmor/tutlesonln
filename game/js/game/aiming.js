import * as THREE from 'three';
const FAR_DEPTH = 1500;
const DEPTH_RESPONSE = 0.04, DEPTH_TOLERANCE = 0.001;

// Near cover must not ask the barrel to converge behind its own muzzle. The UI
// still displays the real obstruction; only the steering target gets a near plane.
export function steeringPoint(origin, direction, hitPoint, pivot, muzzleReach, out = new THREE.Vector3()) {
  const depth = hitPoint ? new THREE.Vector3().subVectors(hitPoint, origin).dot(direction) : FAR_DEPTH;
  const minDepth = new THREE.Vector3().subVectors(pivot, origin).dot(direction) + Math.max(4, muzzleReach + 2);
  return out.copy(origin).addScaledVector(direction, Math.max(minDepth, depth));
}

// Pure, view-relative convergence state. Call once per input frame, never from
// HUD refreshes; retain the returned state in Battle. Direction must be unit.
// Only inverse depth has a response: mouse direction and real hitPoint do not.
// Depth is measured forward from the turret pivot, so translating the camera
// along its view ray cannot change the convergence state. See T-060/aim-audit.md.
export function stableSteeringPoint(origin, direction, hitPoint, pivot, muzzleReach, previous, dt) {
  const pivotDepth = new THREE.Vector3().subVectors(pivot, origin).dot(direction);
  const minimum = Math.max(4, muzzleReach + 2);
  const depth = hitPoint ? new THREE.Vector3().subVectors(hitPoint, origin).dot(direction) : FAR_DEPTH;
  const wanted = Math.max(minimum, depth - pivotDepth), target = 1 / wanted, maximum = 1 / minimum;
  const valid = previous && Number.isFinite(previous.inverseDepth) && previous.inverseDepth > 0 && Number.isFinite(previous.velocity);
  let inverseDepth = valid ? Math.min(maximum, previous.inverseDepth) : target;
  let velocity = valid ? previous.velocity : 0;
  if (inverseDepth >= maximum && velocity > 0) velocity = 0;
  if (valid && dt > 0 && Number.isFinite(dt)) {
    // Exact critically damped response to this frame's target. Inverse depth
    // controls angular parallax; interpolating metres would linger near infinity.
    const omega = 1 / DEPTH_RESPONSE, error = inverseDepth - target;
    const j = velocity + omega * error, decay = Math.exp(-omega * dt);
    inverseDepth = target + (error + j * dt) * decay;
    velocity = (velocity - omega * j * dt) * decay;
    if (inverseDepth > maximum) { inverseDepth = maximum; velocity = Math.min(0, velocity); }
    if (inverseDepth <= 0) { inverseDepth = target; velocity = 0; }
    // Finish exactly on the real target rather than retain an asymptotic miss.
    const tolerance = target * DEPTH_TOLERANCE;
    if (Math.abs(inverseDepth - target) <= tolerance && Math.abs(velocity) <= tolerance / DEPTH_RESPONSE) {
      inverseDepth = target; velocity = 0;
    }
  }
  return {
    point: origin.clone().addScaledVector(direction, pivotDepth + 1 / inverseDepth),
    state: { inverseDepth, velocity },
  };
}

// Vanishing point of a real world-space barrel direction. Homogeneous w=0
// removes camera translation and collision depth; the result is NDC, not a hit.
// Camera matrices must already describe the frame being drawn.
export function projectGunDirection(direction, camera, out = new THREE.Vector2()) {
  const clip = new THREE.Vector4(direction.x, direction.y, direction.z, 0)
    .applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
  if (!(clip.w > 1e-8) || !Number.isFinite(clip.x) || !Number.isFinite(clip.y) || !Number.isFinite(clip.w)) return null;
  return out.set(clip.x / clip.w, clip.y / clip.w);
}

// T-063/aim.md: solve the muzzle at the requested yaw, not at the current yaw.
// The optional pivot/localMuzzle path matches Tank: yaw rotates the muzzle, while
// gun pitch rotates only the shot direction. Use one physical pose for Q/pivot.
// yaw is Tank's hullYaw + localYaw input convention (also on pitched/rolled hulls).
export function barrelAngles(target, muzzle, hullRotation, pivot, localMuzzle) {
  if (pivot && localMuzzle) {
    const delta = target.clone().sub(pivot).applyQuaternion(hullRotation.clone().invert());
    const radius = Math.hypot(delta.x, delta.z);
    const side = THREE.MathUtils.clamp(localMuzzle.x / Math.max(.001, radius), -1, 1);
    const localYaw = Math.atan2(-delta.x, -delta.z) + Math.asin(side);
    const forward = Math.sqrt(Math.max(0, radius * radius - localMuzzle.x * localMuzzle.x)) + localMuzzle.z;
    const hullForward = new THREE.Vector3(0, 0, -1).applyQuaternion(hullRotation);
    const yaw = Math.atan2(-hullForward.x, -hullForward.z) + localYaw;
    return { yaw: Math.atan2(Math.sin(yaw), Math.cos(yaw)),
      pitch: Math.atan2(delta.y - localMuzzle.y, Math.max(.001, forward)) };
  }
  // Legacy point-origin API for callers without turret geometry.
  const delta = target.clone().sub(muzzle);
  const yaw = Math.atan2(-delta.x, -delta.z);
  delta.applyQuaternion(hullRotation.clone().invert());
  // Use horizontal distance, not dot(current turret forward). When the turret is
  // still turning that dot can be negative and used to pitch the gun into the sky.
  return { yaw, pitch: Math.atan2(delta.y, Math.max(.001, Math.hypot(delta.x, delta.z))) };
}
