// The errors that mean AWS has no room now, for the whole account or for this type of machine. They end by
// themselves, so the thread waits. Every other error is a failed start.
const NO_ROOM: Record<string, string> = {
  InsufficientInstanceCapacity: "AWS has no free machines of this type right now",
  InsufficientVolumeCapacity: "AWS has no free disks of this type right now",
  InsufficientFreeAddressesInSubnet: "The network of anvil has no free addresses",
  InstanceLimitExceeded: "The AWS account already runs all the machines its quota allows",
  VcpuLimitExceeded: "The AWS account already uses all the vCPUs its quota allows",
  MaxSpotInstanceCountExceeded: "The AWS account already runs all the Spot machines its quota allows",
  VolumeLimitExceeded: "The AWS account already uses all the disk space its quota allows",
  MaxIOPSLimitExceeded: "The AWS account already uses all the disk speed its quota allows",
  RequestLimitExceeded: "AWS asks for fewer requests at a time",
};

const ONE_ZONE = new Set(["InsufficientInstanceCapacity", "InsufficientVolumeCapacity", "InsufficientFreeAddressesInSubnet"]);

const nameOf = (error: unknown) => (error instanceof Error ? error.name : "");

// Another subnet can still have room.
export const isOneZone = (error: unknown) => ONE_ZONE.has(nameOf(error));

export function noRoomIn(code: string) {
  const reason = Object.hasOwn(NO_ROOM, code) ? NO_ROOM[code] : null;
  return reason ? `${reason} (${code})` : null;
}

export const noRoomFor = (error: unknown) => noRoomIn(nameOf(error));
