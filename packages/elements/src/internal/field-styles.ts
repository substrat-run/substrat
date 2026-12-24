/**
 * The look of a form field with its own input — label, the box, the hint — drawn only from
 * Web Awesome's `--wa-form-control-*` tokens, so a field follows a theme and light or dark
 * without a selector of its own. Shared by the elements that need a native `<input>` inside
 * their shadow root (a combobox's `aria-activedescendant` cannot reach into `wa-input`'s).
 */
import { css } from 'lit';

export const fieldStyles = css`
  :host {
    display: inline-block;
    min-width: 12rem;
    font-family: var(--wa-font-family-body);
    font-size: var(--wa-font-size-m);
    color: var(--wa-form-control-value-color);
  }
  :host([disabled]) {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 0.5em;
  }
  label.label {
    color: var(--wa-form-control-label-color);
    font-weight: var(--wa-form-control-label-font-weight);
    line-height: var(--wa-form-control-label-line-height);
  }
  :host([required]) label.label::after {
    content: var(--wa-form-control-required-content);
    color: var(--wa-form-control-required-content-color);
    margin-inline-start: var(--wa-form-control-required-content-offset);
  }
  .hint {
    color: var(--wa-form-control-hint-color);
    font-weight: var(--wa-form-control-hint-font-weight);
    line-height: var(--wa-form-control-hint-line-height);
    font-size: var(--wa-font-size-s);
  }
  .control {
    display: flex;
    align-items: center;
    gap: var(--wa-space-2xs);
    min-height: var(--wa-form-control-height);
    padding-inline: var(--wa-form-control-padding-inline);
    border: var(--wa-form-control-border-width) var(--wa-form-control-border-style) var(--wa-form-control-border-color);
    border-radius: var(--wa-form-control-border-radius);
    background-color: var(--wa-form-control-background-color);
    cursor: text;
  }
  .control:focus-within {
    outline: var(--wa-focus-ring);
    outline-offset: var(--wa-focus-ring-offset);
  }
  .control input {
    flex: 1;
    min-width: 0;
    padding: 0;
    border: 0;
    outline: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: inherit;
  }
  .control input::placeholder {
    color: var(--wa-form-control-placeholder-color);
  }
  .control button {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: var(--wa-space-3xs);
    border: 0;
    border-radius: var(--wa-border-radius-s);
    background: transparent;
    color: var(--wa-form-control-placeholder-color);
    cursor: pointer;
    font: inherit;
  }
  .control button:hover {
    color: var(--wa-form-control-value-color);
  }
  .control button:focus-visible {
    outline: var(--wa-focus-ring);
  }
  .control svg {
    width: 1em;
    height: 1em;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .panel {
    background: var(--wa-color-surface-raised);
    border: var(--wa-panel-border-width) var(--wa-panel-border-style) var(--wa-color-surface-border);
    border-radius: var(--wa-border-radius-m);
    box-shadow: var(--wa-shadow-m);
    color: var(--wa-form-control-value-color);
  }
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  @media (forced-colors: active) {
    .control:focus-within {
      outline: 2px solid Highlight;
    }
  }
`;
