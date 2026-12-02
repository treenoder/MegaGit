// Commit graph layout. Pure and incremental: feed commits in display order (children before parents),
// get one compact row description per commit. Used by the webview; no DOM or node dependencies.

export const SEG_TOP = 0; // from lane x1 at the top edge to lane x2 at the node's vertical center
export const SEG_BOTTOM = 1; // from lane x1 at the center to lane x2 at the bottom edge
export const SEG_FULL = 2; // straight pass-through on lane x1

export interface GraphRow {
  /** Lane of the commit node. */
  col: number;
  /** Color index of the node. */
  color: number;
  /** Flat list of segments: [x1, x2, color, type] * n */
  segs: number[];
  /** Number of lanes occupied in this row. */
  width: number;
}

export class GraphBuilder {
  /** For every lane: hash of the commit the lane is waiting for, or null when free. */
  private lanes: (string | null)[] = [];
  private colors: number[] = [];
  private nextColor = 0;
  private seen = new Set<string>();

  add(hash: string, parents: string[]): GraphRow {
    const lanes = this.lanes;
    const colors = this.colors;
    const segs: number[] = [];
    let width = 0;
    let col = lanes.indexOf(hash);
    let color: number;
    if (col < 0) {
      // A branch tip: nobody was waiting for this commit. Take the first free lane.
      col = lanes.indexOf(null);
      if (col < 0) col = lanes.length;
      color = this.nextColor++;
      while (lanes.length <= col) {
        lanes.push(null);
        colors.push(0);
      }
    } else {
      color = colors[col];
    }
    for (let i = 0; i < lanes.length; i++) {
      const l = lanes[i];
      if (l === null) continue;
      if (l === hash) {
        segs.push(i, col, colors[i], SEG_TOP);
        lanes[i] = null;
      } else {
        segs.push(i, i, colors[i], SEG_FULL);
      }
      if (i + 1 > width) width = i + 1;
    }
    this.seen.add(hash);
    for (let k = 0; k < parents.length; k++) {
      const p = parents[k];
      if (this.seen.has(p)) continue; // out-of-order history (clock skew): nothing sensible to draw
      let j = lanes.indexOf(p);
      if (j < 0) {
        if (k === 0) {
          j = col; // the first parent continues the node's lane and color
          colors[j] = color;
        } else {
          j = lanes.indexOf(null);
          if (j < 0) j = lanes.length;
          colors[j] = this.nextColor++;
        }
        lanes[j] = p;
      }
      segs.push(col, j, colors[j], SEG_BOTTOM);
      if (j + 1 > width) width = j + 1;
    }
    if (col + 1 > width) width = col + 1;
    while (lanes.length && lanes[lanes.length - 1] === null) {
      lanes.pop();
      colors.pop();
    }
    return { col, color, segs, width };
  }
}

/** Builds rows for a whole list at once. */
export function layoutGraph(commits: { hash: string; parents: string[] }[]): GraphRow[] {
  const b = new GraphBuilder();
  return commits.map(c => b.add(c.hash, c.parents));
}
