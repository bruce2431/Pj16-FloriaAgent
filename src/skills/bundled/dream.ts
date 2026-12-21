import { getOriginalCwd } from '../../bootstrap/state.js'
import { getAutoMemPath } from '../../memdir/paths.js'
import { recordConsolidation } from '../../services/autoDream/consolidationLock.js'
import { buildConsolidationPrompt } from '../../services/autoDream/consolidationPrompt.js'
import { getProjectDir } from '../../utils/sessionStorage.js'
import { registerBundledSkill } from '../bundledSkills.js'

export function registerDreamSkill(): void {
  registerBundledSkill({
    name: 'dream',
    description:
      'Memory consolidation — review recent sessions and daily logs, merge new signal into memory topic files, and refresh the memory index.',
    whenToUse:
      'When the user asks to consolidate or organize memory, or from the nightly dream schedule in assistant mode.',
    userInvocable: true,
    async getPromptForCommand(args) {
      await recordConsolidation()
      const prompt = buildConsolidationPrompt(
        getAutoMemPath(),
        getProjectDir(getOriginalCwd()),
        args,
      )
      return [{ type: 'text', text: prompt }]
    },
  })
}
