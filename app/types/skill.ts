export interface SkillWorkflowRef {
  path: string;
  name?: string;
  description: string;
  fileId?: string;
  inputVariables?: string[]; // variables used but not initialized by any node
}

export interface SkillMetadata {
  id: string;
  folderId: string;
  skillMdFileId: string;
  systemPromptFileId?: string;
  name: string;
  description: string;
  workflows: SkillWorkflowRef[];
}

export interface LoadedSkill extends SkillMetadata {
  instructions: string;
  systemPrompt?: string;
  references: string[];
}
