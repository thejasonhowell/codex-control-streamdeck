import streamDeck from "@elgato/streamdeck";

import { CodexPromptAction } from "./actions/codex-prompt.js";
import {
  ApproveAction,
  ClipboardReplyAction,
  NewTaskAction,
  RejectAction,
  StopTurnAction,
} from "./actions/control-actions.js";
import { DesktopTaskStatusAction } from "./actions/desktop-task-status.js";
import { LaunchSkillAction } from "./actions/launch-skill.js";
import { OpenCodexAction } from "./actions/open-codex.js";
import { ReasoningControlAction } from "./actions/reasoning-control.js";
import { ReviewRepositoryAction } from "./actions/review-repository.js";

streamDeck.logger.setLevel("info");
streamDeck.actions.registerAction(new CodexPromptAction());
streamDeck.actions.registerAction(new DesktopTaskStatusAction());
streamDeck.actions.registerAction(new ReviewRepositoryAction());
streamDeck.actions.registerAction(new LaunchSkillAction());
streamDeck.actions.registerAction(new ApproveAction());
streamDeck.actions.registerAction(new RejectAction());
streamDeck.actions.registerAction(new StopTurnAction());
streamDeck.actions.registerAction(new NewTaskAction());
streamDeck.actions.registerAction(new ClipboardReplyAction());
streamDeck.actions.registerAction(new ReasoningControlAction());
streamDeck.actions.registerAction(new OpenCodexAction());
streamDeck.connect();
