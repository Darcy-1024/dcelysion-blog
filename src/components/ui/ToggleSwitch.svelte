<script lang="ts">
/**
 * ToggleSwitch 原子组件（Svelte 5 Runes 交互状态层）
 * 用于设置面板等需要持续交互状态的开关控件
 */
interface Props {
	checked: boolean;
	disabled?: boolean;
	ariaLabel?: string;
	id?: string;
	onchange?: (checked: boolean) => void;
}

let {
	checked = $bindable(false),
	disabled = false,
	ariaLabel,
	id,
	onchange,
}: Props = $props();

function handleToggle() {
	if (disabled) return;
	const next = !checked;
	checked = next;
	onchange?.(next);
}
</script>

<button
	{id}
	type="button"
	role="switch"
	aria-checked={checked}
	aria-label={ariaLabel}
	{disabled}
	class="ui-toggle-switch"
	class:is-checked={checked}
	onclick={handleToggle}
>
	<span class="ui-toggle-thumb" aria-hidden="true"></span>
</button>

<style>
.ui-toggle-switch {
	position: relative;
	display: inline-flex;
	align-items: center;
	width: 2.5rem;
	height: 1.375rem;
	padding: 0.125rem;
	border-radius: 9999px;
	border: 1px solid var(--outline-variant);
	background-color: var(--surface-container-high);
	cursor: pointer;
	flex-shrink: 0;
	transition:
		background-color var(--duration-normal) var(--ease-standard),
		border-color var(--duration-normal) var(--ease-standard),
		transform var(--duration-fast) var(--ease-snappy);
}

.ui-toggle-switch:active:not(:disabled) {
	transform: scale(0.96);
}

.ui-toggle-switch.is-checked {
	background-color: var(--primary);
	border-color: var(--primary);
}

.ui-toggle-switch:disabled {
	opacity: 0.45;
	cursor: not-allowed;
}

.ui-toggle-thumb {
	width: 1rem;
	height: 1rem;
	border-radius: 9999px;
	background-color: #ffffff;
	box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
	transform: translateX(0);
	transition:
		transform var(--duration-medium) var(--ease-bounce),
		width var(--duration-fast) var(--ease-snappy);
}

.ui-toggle-switch:active:not(:disabled) .ui-toggle-thumb {
	width: 1.1875rem;
}

.ui-toggle-switch.is-checked .ui-toggle-thumb {
	transform: translateX(1.125rem);
}

.ui-toggle-switch.is-checked:active:not(:disabled) .ui-toggle-thumb {
	transform: translateX(0.9375rem);
}

@media (prefers-reduced-motion: reduce) {
	.ui-toggle-switch,
	.ui-toggle-thumb {
		transition: none;
	}
	.ui-toggle-switch:active:not(:disabled) {
		transform: none;
	}
	.ui-toggle-switch:active:not(:disabled) .ui-toggle-thumb {
		width: 1rem;
	}
	.ui-toggle-switch.is-checked:active:not(:disabled) .ui-toggle-thumb {
		transform: translateX(1.125rem);
	}
}
</style>
