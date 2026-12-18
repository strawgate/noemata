import { defineSlotRecipe } from '@chakra-ui/react';
import { menuAnatomy } from '@chakra-ui/react/anatomy';

/**
 * Removes rounded corners from menu content and items. Menu items use a pointer
 * cursor because Chakra's `menuitem` cursor token is `default`. The menu recipe
 * supplies the background, border, shadow, and open/close animation through the
 * deep merge in `createSystem`.
 *
 * `trigger="select"` outlines the content in `border.emphasized`, like the
 * timerange popover and the Option dropdown, for a menu that a select-style
 * trigger opens, such as the timerange compare menu.
 */
export const menuRecipe = defineSlotRecipe({
  slots: menuAnatomy.keys(),
  base: {
    content: {
      borderRadius: 'none',
    },
    item: {
      borderRadius: 'none',
      cursor: 'pointer',
    },
  },
  variants: {
    trigger: {
      select: {
        content: {
          // The outline does not change the content dimensions.
          outlineWidth: '1px',
          outlineStyle: 'solid',
          outlineColor: 'border.emphasized',
          outlineOffset: '-1px',
        },
      },
    },
  },
});
