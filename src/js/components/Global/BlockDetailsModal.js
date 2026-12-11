import { BlockIcon } from '@wordpress/block-editor';
import { createPortal, useEffect, useRef, useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import axios from 'axios';
import FinderTabs from './FinderTabs';
import ResultItem from './ResultItem';

// Tab order, also used to pick the first tab with results.
const TAB_ORDER = ['content', 'templates', 'patterns'];

/**
 * Render a modal with block details and the posts that use the block.
 *
 * @param {Object}   props            The component props.
 * @param {Object}   props.block      The block data to display.
 * @param {boolean}  props.open       Whether the modal is open.
 * @param {Function} props.onClose    Callback to close the modal.
 * @param {boolean}  props.isDisabled Whether the block is disabled.
 * @param {boolean}  props.isFiltered Whether the block is filtered.
 * @param {Function} props.onToggle   Toggles the block. Returns a Promise.
 * @param {Function} props.onPrev     Show the previous block, or null if none.
 * @param {Function} props.onNext     Show the next block, or null if none.
 * @return {Element}                  The BlockDetailsModal component.
 */
export default function BlockDetailsModal({
	block,
	open,
	onClose,
	isDisabled,
	isFiltered,
	onToggle,
	onPrev,
	onNext,
}) {
	const [toggling, setToggling] = useState(false);
	const [results, setResults] = useState([]); // Content: posts, pages, synced patterns. Paginated.
	const [total, setTotal] = useState(0); // Total content results.
	const [templates, setTemplates] = useState([]); // Templates and template parts.
	const [themePatterns, setThemePatterns] = useState([]); // Available, not necessarily used.
	const [activeTab, setActiveTab] = useState('content');
	const chosenTabRef = useRef(null); // Tab the user picked, kept while moving between blocks.
	const [page, setPage] = useState(1);
	const [perPage, setPerPage] = useState(20);
	const [searching, setSearching] = useState(false);
	const closeButtonRef = useRef(null);
	const previousFocusRef = useRef(null);
	const shownBlockRef = useRef(null); // Block currently shown, to return focus to on close.
	shownBlockRef.current = block?.name || shownBlockRef.current;
	const activeBlockRef = useRef(null); // Block currently shown, to ignore stale responses.
	const requestRef = useRef(null); // AbortController for the in-flight request.

	const postTypes = gbm_localize?.postTypes || [];

	/**
	 * Get the label for a post type.
	 *
	 * @param {string} type The post type name.
	 * @return {string}     The post type label.
	 */
	function getPostTypeLabel(type) {
		const found = postTypes.find((pt) => pt.name === type);
		return found ? found.label : type;
	}

	/**
	 * Embed providers whose saved slug differs from the variation's slug.
	 * The slug is taken from the oEmbed provider name, so a rebrand changes it
	 * (e.g. Twitter embeds are now saved as "x").
	 */
	const providerAliases = {
		twitter: ['twitter', 'x'],
	};

	/**
	 * Build the Block Finder query for a block.
	 * Variations aren't saved under their own name: they're the parent block
	 * with identifying attributes, so search for the parent plus those attributes.
	 *
	 * @param {Object} target The block data.
	 * @return {Object}       The request body, e.g. { block: 'core/embed', attrs: { providerNameSlug: 'youtube' } }.
	 *                        An attribute value can be an array to match any of several values.
	 */
	function getFinderQuery(target) {
		if (!target.variation) {
			return { block: target.name };
		}
		const attributes = target.attributes || {};
		let keys = Object.keys(attributes);
		if (Array.isArray(target.isActive)) {
			// Keys core uses to identify the variation.
			keys = target.isActive;
		} else if ('providerNameSlug' in attributes) {
			// Embed variations are identified by provider only (their isActive is a function).
			keys = ['providerNameSlug'];
		}
		const attrs = {};
		keys.forEach((key) => {
			if (key in attributes) {
				attrs[key] = attributes[key];
			}
		});
		// Match any known slug for the provider.
		if (providerAliases[attrs.providerNameSlug]) {
			attrs.providerNameSlug = providerAliases[attrs.providerNameSlug];
		}
		return { block: target.variation, attrs };
	}

	/**
	 * Search for posts containing this block.
	 *
	 * @param {Object} target  The block data.
	 * @param {number} pageNum The page number.
	 */
	function findBlock(target, pageNum = 1) {
		const blockName = target.name;
		// Cancel any request still running.
		requestRef.current?.abort();
		const controller = new AbortController();
		requestRef.current = controller;

		setSearching(true);
		axios({
			method: 'POST',
			url: gbm_localize.root + 'gbm/block_finder/',
			headers: {
				'X-WP-Nonce': gbm_localize.nonce,
				'Content-Type': 'application/json',
			},
			data: { ...getFinderQuery(target), page: pageNum },
			signal: controller.signal,
		})
			.then(function (res) {
				// Ignore responses for a block that's no longer shown.
				if (blockName !== activeBlockRef.current) {
					return;
				}
				const { data = {} } = res;
				if (data?.success) {
					if (pageNum === 1) {
						// Templates and theme patterns come with page 1 only.
						const newTemplates = data.templates || [];
						const newPatterns = data.theme_patterns || [];
						setResults(data.posts);
						setTemplates(newTemplates);
						setThemePatterns(newPatterns);
						setActiveTab(
							pickTab({
								content: data.total,
								templates: newTemplates.length,
								patterns: newPatterns.length,
							})
						);
					} else {
						setResults((prev) => [...prev, ...data.posts]);
					}
					setTotal(data.total);
					setPage(pageNum);
					setPerPage(data.per_page);
				}
				setSearching(false);
			})
			.catch(function (error) {
				if (axios.isCancel(error)) {
					return; // Cancelled on purpose; a newer request owns the state.
				}
				console.warn(error);
				if (blockName === activeBlockRef.current) {
					setSearching(false);
				}
			});
	}

	/**
	 * Pick the tab to show for a new set of results: the tab the user chose
	 * earlier if it has results, otherwise the first tab with results.
	 *
	 * @param {Object} counts Result counts keyed by tab.
	 * @return {string}       The tab key.
	 */
	function pickTab(counts) {
		const chosen = chosenTabRef.current;
		if (chosen && counts[chosen] > 0) {
			return chosen;
		}
		return TAB_ORDER.find((key) => counts[key] > 0) || 'content';
	}

	/**
	 * Select a tab and remember the choice.
	 *
	 * @param {string} key The tab key.
	 */
	function selectTab(key) {
		chosenTabRef.current = key;
		setActiveTab(key);
	}

	/**
	 * Load more results.
	 */
	function loadMore() {
		if (block) {
			findBlock(block, page + 1);
		}
	}

	// Auto-search when panel opens with a new block.
	useEffect(() => {
		if (!open || !block) {
			return;
		}
		activeBlockRef.current = block.name;
		setResults([]);
		setTemplates([]);
		setThemePatterns([]);
		setTotal(0);
		setPage(1);
		findBlock(block, 1);

		// Cancel the request when switching blocks or closing the modal.
		return () => {
			activeBlockRef.current = null;
			requestRef.current?.abort();
		};
	}, [open, block?.name]); // eslint-disable-line react-hooks/exhaustive-deps

	// Keyboard controls: Escape closes, arrow keys move between blocks.
	useEffect(() => {
		if (!open) {
			return;
		}
		function handleKeyDown(e) {
			if (e.key === 'Escape') {
				onClose();
				return;
			}
			// Ignore modified keys, typing in form fields, and tabs (which use
			// the arrow keys to move between tabs).
			const tag = e.target?.tagName;
			if (
				e.altKey ||
				e.ctrlKey ||
				e.metaKey ||
				e.shiftKey ||
				tag === 'INPUT' ||
				tag === 'TEXTAREA' ||
				tag === 'SELECT' ||
				e.target?.getAttribute?.('role') === 'tab'
			) {
				return;
			}
			if ((e.key === 'ArrowLeft' || e.key === 'ArrowUp') && onPrev) {
				e.preventDefault();
				onPrev();
			} else if (
				(e.key === 'ArrowRight' || e.key === 'ArrowDown') &&
				onNext
			) {
				e.preventDefault();
				onNext();
			}
		}
		document.addEventListener('keydown', handleKeyDown);
		return () => document.removeEventListener('keydown', handleKeyDown);
	}, [open, onClose, onPrev, onNext]);

	// Prevent body scroll and manage focus while open.
	useEffect(() => {
		if (!open) {
			return;
		}
		previousFocusRef.current = document.activeElement;
		document.body.classList.add('gbm-no-scroll');
		closeButtonRef.current?.focus();

		return () => {
			document.body.classList.remove('gbm-no-scroll');

			// Return focus to the info button of the block shown last, so moving
			// between blocks and closing leaves you on that block in the list.
			const name = shownBlockRef.current;
			const infoButton = name
				? document
						.querySelector(
							`.block-button[data-id="${CSS.escape(name)}"]`
						)
						?.closest('.gbm-block-item')
						?.querySelector('.block-button--info')
				: null;
			(infoButton || previousFocusRef.current)?.focus?.();
		};
	}, [open]);

	if (!block || !open) {
		return null;
	}

	const hasMore = results.length < total;

	/**
	 * Render a tab's result list, or a message when it's empty.
	 *
	 * @param {Array}  items      The results.
	 * @param {string} emptyLabel Message when there are no results.
	 * @return {Element}          The list.
	 */
	function renderList(items, emptyLabel) {
		if (!items.length) {
			return (
				<p className="gbm-block-modal--finder-empty">{emptyLabel}</p>
			);
		}
		return (
			<div className="gbm-block-modal--finder-list">
				{items.map((item) => (
					<ResultItem
						key={`${item.type}-${item.id}`}
						post={item}
						postTypeLabel={
							item.type_label || getPostTypeLabel(item.type)
						}
					/>
				))}
			</div>
		);
	}

	const hasAnyResults =
		results.length > 0 || templates.length > 0 || themePatterns.length > 0;

	// Only in theme patterns, which are available, not used: flag it as unused.
	const isUnused = hasAnyResults && total === 0 && templates.length === 0;

	const enabled = !isDisabled && !isFiltered;

	/**
	 * Toggle the block's enabled state.
	 */
	function handleToggle() {
		if (toggling || isFiltered || !onToggle) {
			return;
		}
		setToggling(true);
		Promise.resolve(onToggle()).finally(() => setToggling(false));
	}

	return createPortal(
		<div
			className="gbm-block-modal-overlay"
			onClick={(e) => {
				// Close only when the backdrop itself is clicked.
				if (e.target === e.currentTarget) {
					onClose();
				}
			}}
		>
			<div
				className="gbm-block-modal"
				role="dialog"
				aria-modal="true"
				aria-labelledby="gbm-block-modal-title"
			>
				<div className="gbm-block-modal--content">
					<button
						ref={closeButtonRef}
						type="button"
						className="gbm-block-modal--close"
						onClick={onClose}
						aria-label={__('Close', 'block-manager')}
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 24 24"
							width="20"
							height="20"
							aria-hidden="true"
						>
							<path
								fill="currentColor"
								d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"
							/>
						</svg>
					</button>
					<div className="gbm-block-modal--block-info">
						<div className="gbm-block-modal--block-icon">
							<BlockIcon icon={block.icon} />
						</div>
						<div className="gbm-block-modal--block-meta">
							<h4
								className="gbm-block-modal--block-title"
								id="gbm-block-modal-title"
							>
								{block.title}
							</h4>
							{block.variation ? (
								<span className="gbm-block-modal--block-variation">
									{__('Variation of', 'block-manager')}{' '}
									<code className="gbm-block-modal--block-name">
										{block.variation}
									</code>
								</span>
							) : (
								<code className="gbm-block-modal--block-name">
									{block.name}
								</code>
							)}
						</div>
					</div>
					<div className="gbm-block-modal--block-info align-start">
						<>
							<div className="gbm-block-switch-wrapper">
								<button
									type="button"
									role="switch"
									aria-checked={enabled}
									aria-label={__(
										'Toggle block',
										'block-manager'
									)}
									className={`gbm-block-switch${
										enabled ? '' : ' disabled'
									}${toggling ? ' loading' : ''}`}
									onClick={handleToggle}
								>
									<div className="gbm-block-switch--inner">
										<span></span>
									</div>
								</button>
							</div>
							{!!block.description && (
								<p className="gbm-block-modal--block-desc">
									{block.description}
								</p>
							)}
						</>
					</div>

					<div className="gbm-block-modal--finder">
						<div className="gbm-block-modal--finder-title">
							<h4>{__('Block Finder', 'block-manager')}</h4>
							{isUnused && (
								<span className="gbm-block-modal--finder-unused">
									{__(
										'Not used in any content or templates',
										'block-manager'
									)}
								</span>
							)}
						</div>
						{searching && !hasAnyResults && (
							<p className="gbm-block-modal--finder-searching">
								{__('Searching\u2026', 'block-manager')}
							</p>
						)}
						{!searching && !hasAnyResults && (
							<p className="gbm-block-modal--finder-empty">
								{__(
									'Not found in any content, templates or theme patterns.',
									'block-manager'
								)}
							</p>
						)}
						{hasAnyResults && (
							<>
								<FinderTabs
									idPrefix="gbm-finder"
									active={activeTab}
									onChange={selectTab}
									tabs={[
										{
											key: 'content',
											label: __(
												'Content',
												'block-manager'
											),
											count: total,
										},
										{
											key: 'templates',
											label: __(
												'Templates',
												'block-manager'
											),
											count: templates.length,
										},
										{
											key: 'patterns',
											label: __(
												'Theme Patterns',
												'block-manager'
											),
											count: themePatterns.length,
										},
									]}
								/>
								<div
									className="gbm-block-modal--finder-results"
									role="tabpanel"
									id="gbm-finder-panel"
									aria-labelledby={`gbm-finder-tab-${activeTab}`}
									key={activeTab} // Start each tab scrolled to the top.
								>
									{activeTab === 'content' &&
										renderList(
											results,
											__(
												'Not used in any posts, pages or synced patterns.',
												'block-manager'
											)
										)}
									{activeTab === 'content' && hasMore && (
										<div className="gbm-block-modal--finder-load-more">
											<button
												type="button"
												onClick={loadMore}
												disabled={searching}
											>
												{searching
													? __(
															'Loading\u2026',
															'block-manager'
														)
													: __(
															'Load More',
															'block-manager'
														)}
											</button>
										</div>
									)}
									{activeTab === 'templates' &&
										renderList(
											templates,
											__(
												'Not used in any templates or template parts.',
												'block-manager'
											)
										)}
									{activeTab === 'patterns' && (
										<>
											<p className="gbm-block-modal--finder-note">
												{__(
													'Available in the theme, not necessarily used.',
													'block-manager'
												)}
											</p>
											{renderList(
												themePatterns,
												__(
													'Not in any theme patterns.',
													'block-manager'
												)
											)}
										</>
									)}
								</div>
							</>
						)}
					</div>
				</div>
			</div>
		</div>,
		document.body
	);
}
