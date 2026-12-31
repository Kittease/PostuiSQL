// The cells of the terminal in the video, in pixels. The drawings and the program share them: it is
// what makes the frames of the one land on the frames of the other.

/** The size of a cell when nothing is zoomed. */
export const cell = { width: 17, height: 35 }

/** Where the lines of the box-drawing characters cross in a cell, and the radius of `╭`. */
export const middle = { x: 9, y: 18, radius: 8 }

/** How thick a line of `─` or `│` is, and the line of the pen when the sheets come together. */
export const line = 2

/** Where the first cell is in the picture of 2560x1440. */
export const origin = { x: 158, y: 31 }

/** The height of the part of the picture where the program is. The caption is below. */
export const stage = { width: 2560, height: 1322 }
