import { useRef } from '@wordpress/element';

/**
 * Accessible tabs for the Block Finder result groups.
 *
 * Follows the WAI-ARIA tabs pattern: one tab in the tab order, ←/→ (and Home/End)
 * move between tabs and select them. The details modal ignores arrow keys while a
 * tab has focus, so they don't also move to the previous/next block.
 *
 * @param {Object}   props          The component props.
 * @param {Array}    props.tabs     Tabs: [{ key, label, count }].
 * @param {string}   props.active   The selected tab key.
 * @param {Function} props.onChange Called with the tab key when a tab is selected.
 * @param {string}   props.idPrefix Prefix for tab and panel ids.
 * @return {Element}                The FinderTabs component.
 */
export default function FinderTabs({ tabs, active, onChange, idPrefix }) {
	const tabRefs = useRef({});

	/**
	 * Move focus and selection with the keyboard.
	 *
	 * @param {Object} e     The keydown event.
	 * @param {number} index Index of the focused tab.
	 */
	function handleKeyDown(e, index) {
		let next = null;
		if (e.key === 'ArrowRight') {
			next = (index + 1) % tabs.length;
		} else if (e.key === 'ArrowLeft') {
			next = (index - 1 + tabs.length) % tabs.length;
		} else if (e.key === 'Home') {
			next = 0;
		} else if (e.key === 'End') {
			next = tabs.length - 1;
		}
		if (next === null) {
			return;
		}
		e.preventDefault();
		const key = tabs[next].key;
		onChange(key);
		tabRefs.current[key]?.focus();
	}

	return (
		<div className="gbm-finder-tabs" role="tablist">
			{tabs.map((tab, index) => {
				const selected = tab.key === active;
				return (
					<button
						key={tab.key}
						ref={(el) => (tabRefs.current[tab.key] = el)}
						type="button"
						role="tab"
						id={`${idPrefix}-tab-${tab.key}`}
						aria-selected={selected}
						aria-controls={`${idPrefix}-panel`}
						tabIndex={selected ? 0 : -1}
						className={`gbm-finder-tabs--tab${
							selected ? ' is-active' : ''
						}${tab.count === 0 ? ' is-empty' : ''}`}
						onClick={() => onChange(tab.key)}
						onKeyDown={(e) => handleKeyDown(e, index)}
					>
						{tab.label}
						<span className="gbm-finder-tabs--count">
							{tab.count}
						</span>
					</button>
				);
			})}
		</div>
	);
}
