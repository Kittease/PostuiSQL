# Terminals

What PostuiSQL needs from a terminal, what was checked in which one, and what to do when a key, a colour or a character is missing.

## What was checked, and how

| Terminal | Keys | Colours | How it was checked |
| --- | --- | --- | --- |
| Rex 1.1 | all work | all | The keys were pressed in Rex with `rex send-key`, with and without the kitty keyboard protocol, and the bytes it sent were recorded. PostuiSQL ran in it. |
| Terminal.app of macOS 27 | expected to work, not pressed | all | Asked from a program: it announces `COLORTERM=truecolor` and does not know the kitty protocol, so it sends control characters. Its entry in terminfo gives the bytes of <kbd>Shift+Tab</kbd> and Backspace. |
| iTerm2 | expected to work, not pressed | all | Not installed on the machine of the check. Whichever of the three forms below it is set to send is tested. |
| Windows Terminal, and the console of Windows | some are missing: see [Windows](#windows) | all | Not opened. The tests of the keys and of the colours run on Windows in CI, also compiled. What is missing comes from the source of the runtime of the executable. |
| Linux | not checked in a terminal | 16 to all | The same tests run on Linux in CI. |

Terminals send the same key in three forms: a control character, the kitty protocol, or the form of xterm. The tests in `src/ui/terminal-keys.test.ts` send each key of the next table in the three forms and check what it does.

| Key | Control character | kitty | xterm |
| --- | --- | --- | --- |
| <kbd>Ctrl+h</kbd> | `08` | `ESC [104;5u` | `ESC [27;5;104~` |
| <kbd>Ctrl+j</kbd> | `0A` | `ESC [106;5u` | `ESC [27;5;106~` |
| <kbd>Ctrl+k</kbd> | `0B` | `ESC [107;5u` | `ESC [27;5;107~` |
| <kbd>Ctrl+l</kbd> | `0C` | `ESC [108;5u` | `ESC [27;5;108~` |
| <kbd>Shift+Tab</kbd> | `ESC [Z` | `ESC [9;2u` | `ESC [27;2;9~` |
| <kbd>Ctrl+Space</kbd> | `00` | `ESC [32;5u` | `ESC [27;5;32~` |

## Keys that do not arrive

Some keys look the same to a program as others, and a system or a terminal can keep a key for itself. Each one has another key that always arrives:

| Key | What can happen | Use instead |
| --- | --- | --- |
| <kbd>Ctrl+h</kbd> | Some terminals send the same byte for Backspace. PostuiSQL reads it as Backspace where a text is typed, and as <kbd>Ctrl+h</kbd> elsewhere. | <kbd>Ctrl+w h</kbd> |
| <kbd>Ctrl+j</kbd> | It is a line feed, which some terminals also send for Ctrl+Enter. | <kbd>Ctrl+w j</kbd> |
| <kbd>Ctrl+k</kbd>, <kbd>Ctrl+l</kbd> | A terminal can use them, to clear its screen for instance. | <kbd>Ctrl+w k</kbd>, <kbd>Ctrl+w l</kbd> |
| <kbd>Shift+Tab</kbd> | Without its own sequence, it is <kbd>Tab</kbd>. | <kbd>Ctrl+w W</kbd> |
| <kbd>Ctrl+Space</kbd> | macOS can use it to change the keyboard layout. | <kbd>Ctrl+n</kbd> |

Ctrl+i is <kbd>Tab</kbd> and Ctrl+m is <kbd>Enter</kbd> in a terminal without the kitty protocol. Do not give these two to an action in `config.toml`.

Any key can be changed: see [Keys](keys.md#change-the-keys).

## Windows

The runtime of the executable (scriptc 0.6.0) does not ask the console of Windows for the keys that are not characters. The mouse, the arrows, <kbd>Home</kbd>, <kbd>End</kbd>, <kbd>PgUp</kbd>, <kbd>PgDn</kbd> and the function keys are then expected not to arrive, <kbd>Shift+Tab</kbd> to be <kbd>Tab</kbd>, and Backspace to be the byte of <kbd>Ctrl+h</kbd>. This is what its source says: it was not seen on a machine.

Everything can be done without these keys: <kbd>h</kbd> <kbd>j</kbd> <kbd>k</kbd> <kbd>l</kbd> move, <kbd>Ctrl+d</kbd> and <kbd>Ctrl+u</kbd> scroll, <kbd>Ctrl+p</kbd> and <kbd>Ctrl+n</kbd> go through the earlier commands, and Backspace erases.

## Colours

| The terminal has | How PostuiSQL knows | What it draws |
| --- | --- | --- |
| every colour | `COLORTERM` is `truecolor` or `24bit`, `TERM` is that of kitty, Ghostty, Rex or Alacritty, or the system is Windows and `TERM` is not set | the theme as it is |
| 256 colours | `TERM` contains `256color` | the nearest colours of the theme |
| 16 colours | anything else | the `terminal` theme, unless `--theme`, or `:theme <name>` later, asks for another |
| none | `NO_COLOR` is not empty, or `--no-color` is given | the cursor, matches and badges in reverse, what is selected underlined |

To use only the 16 colours of any terminal, write this in `config.toml`, or type `:set ui.theme terminal`:

```text
[ui]
theme = "terminal"
```

Without colours, the series of a chart look the same: read their numbers in the Results tab.

A new row has a `+` on its left and a deleted one a `-`, so that they can be told from the others in a terminal without colours, italics or crossed-out text.

With `TERM=dumb`, the terminal cannot place text on the screen, and the interface does not open. The commands work.

## Characters

PostuiSQL draws lines, marks and bars that a few fonts and consoles do not have. To draw them in ASCII, write this in `config.toml`, or type `:set ui.glyphs ascii`:

```text
[ui]
glyphs = "ascii"
```

The letters of your data stay as they are. A symbol in your data that is also one of the interface, such as `→` or `…`, is shown in ASCII too, but what you copy, edit and export keeps it.

## Size

The smallest terminal is 60 columns by 16 rows. In a smaller one, a message says so, and the interface comes back as it was when there is room again. The tests check it down to one cell.
