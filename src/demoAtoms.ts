/** What this demo's inline atoms look like to the measurer: the resolvers an app passes to paginationPlugin. */
import type { InlineAtoms } from "./inlineAtoms"
import { VARIABLE } from "./typography"

export const demoAtoms: InlineAtoms = {
  citation: (node) => {
    const { text, selectedCitation, fontSize, fontFamily, bold, italic } = node.attrs
    return { text: (selectedCitation as string | null) ?? (text as string), font: { size: fontSize, family: fontFamily, bold, italic } }
  },
  templateVariable: (node) => ({ text: node.attrs.name as string, chip: VARIABLE }),
}
