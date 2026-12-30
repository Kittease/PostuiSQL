# Terminals

What PostuiSQL needs from a terminal, what was checked in which one, and what to do when a key, a colour or a character is missing.

## What was checked, and how

| Terminal | Keys | Colours | How it was checked |
| --- | --- | --- | --- |
| Rex 1.1 | all work | all | The keys were pressed in Rex with `rex send-key`, with and without the kitty keyboard protocol, and the bytes it sent were recorded. PostuiSQL ran in it. |
| Terminal.app of macOS 27 | expected to work, not pressed | all | Asked from a program: it announces `COLORTERM=truecolor` and does not know the kitty protocol, so it sends control characters. Its entry in terminfo gives the bytes of <kbd>Shift+Tab</kbd> and Backspace. |
| iTerm2 | expected to work, not pressed | all | Not installed on the machine of the check. Whichever of the three forms below it is set to send is tested. |
| Windows Terminal, and the console of Windows | all work | all | The executable runs in CI in a pseudo console, which is what Windows Terminal opens for a program. The test sends the keys as Windows Terminal does, and also as plain sequences, then reads the screen: see [Windows](#windows). The window of Windows Terminal itself was not opened. |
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
| <kbd>Ctrl+i</kbd> | Without the kitty protocol, it is <kbd>Tab</kbd>. | <kbd>gi</kbd> |

In the same way, Ctrl+m is <kbd>Enter</kbd> without the kitty protocol. Do not make Ctrl+i or Ctrl+m the only key of an action in `config.toml`.

Any key can be changed: see [Keys](keys.md#change-the-keys).

## Windows

On Windows, the executable asks the console for every key and for the mouse, and looks at the size of the window ten times a second. In CI, on the `windows-latest` machine of GitHub, these arrived:

- letters, with `é`, `日` and `😀`
- the arrows, <kbd>Home</kbd>, <kbd>End</kbd>, <kbd>PgUp</kbd>, <kbd>PgDn</kbd>, F1 and F5
- <kbd>Tab</kbd>, <kbd>Shift+Tab</kbd>, <kbd>Esc</kbd>, <kbd>Enter</kbd> and Backspace, which is not the byte of <kbd>Ctrl+h</kbd>
- <kbd>Ctrl+c</kbd>, <kbd>Ctrl+d</kbd>, <kbd>Ctrl+h</kbd>, <kbd>Ctrl+j</kbd>, <kbd>Ctrl+k</kbd> and <kbd>Ctrl+Space</kbd>
- clicks, a pasted text and a new size of the window

The lines, the marks and the text were at their place, also after the window changed size. Not checked there: the colours as they look, the wheel of the mouse, an older Windows, and another console such as that of Git Bash.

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
