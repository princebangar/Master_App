/**
 * Room to leave around a trip when the map frames it, for any screen size. `width` is the screen width and `room` the height of
 * the map that is really visible (not under the header or the bottom sheet). The pin labels are wide bubbles standing above their
 * point, so they need space at the top and the sides; on a small screen the space shrinks so the trip itself keeps room.
 */
export const tripPadding = (width, room) => {
  const side = Math.round(Math.min(96, width * 0.22));
  const h = Math.max(0, room);
  return { top: Math.round(Math.min(64, h * 0.3)), bottom: Math.round(Math.min(28, h * 0.12)), left: side, right: side };
};
