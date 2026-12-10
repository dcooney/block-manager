import { BlockIcon } from '@wordpress/block-editor';
import { createPortal, useEffect, useRef, useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import axios from 'axios';
import ResultItem from './ResultItem';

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
	const contentRef = useRef(null);
	const [toggling, setToggling] = useState(false);
	const [results, setResults] = useState([]);
	const [total, setTotal] = useState(0);
	const [page, setPage] = useState(1);
	const [perPage, setPerPage] = useState(20);
	const [searching, setSearching] = useState(false);
	const closeButtonRef = useRef(null);
	const previousFocusRef = useRef(null);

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
	 * Search for posts containing this block.
	 *
	 * @param {string} blockName The block name.
	 * @param {number} pageNum   The page number.
	 */
	function findBlock(blockName, pageNum = 1) {
		setSearching(true);
		axios({
			method: 'POST',
			url: gbm_localize.root + 'gbm/block_finder/',
			headers: {
				'X-WP-Nonce': gbm_localize.nonce,
				'Content-Type': 'application/json',
			},
			data: { block: blockName, page: pageNum },
		})
			.then(function (res) {
				const { data = {} } = res;
				if (data?.success) {
					if (pageNum === 1) {
						setResults(data.posts);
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
				console.warn(error);
				setSearching(false);
			});
	}

	/**
	 * Load more results.
	 */
	function loadMore() {
		if (block) {
			findBlock(block.name, page + 1);
		}
	}

	// Auto-search when panel opens with a new block.
	useEffect(() => {
		if (open && block) {
			setResults([]);
			setTotal(0);
			setPage(1);
			findBlock(block.name, 1);
			if (contentRef.current) {
				contentRef.current.scrollTop = 0;
			}
		}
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
			// Ignore modified keys and typing in form fields.
			const tag = e.target?.tagName;
			if (
				e.altKey ||
				e.ctrlKey ||
				e.metaKey ||
				e.shiftKey ||
				tag === 'INPUT' ||
				tag === 'TEXTAREA' ||
				tag === 'SELECT'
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
			previousFocusRef.current?.focus?.();
		};
	}, [open]);

	if (!block || !open) {
		return null;
	}

	const hasMore = results.length < total;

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
				<div className="gbm-block-modal--content" ref={contentRef}>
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
							<code className="gbm-block-modal--block-name">
								{block.name}
							</code>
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
					{!!block.variation && (
						<div className="gbm-block-modal--details">
							{!!block.variation && (
								<div className="gbm-block-modal--detail">
									<span className="gbm-block-modal--detail-label">
										{__('Variation of', 'block-manager')}
									</span>
									<span className="gbm-block-modal--detail-value">
										{block.variation}
									</span>
								</div>
							)}
						</div>
					)}

					<div className="gbm-block-modal--finder">
						<div className="gbm-block-modal--finder-title">
							<h4>{__('Block Finder', 'block-manager')}</h4>
							{results.length > 0 && (
								<span>
									<strong>{total}</strong>{' '}
									{total === 1
										? __('post found', 'block-manager')
										: __('posts found', 'block-manager')}
								</span>
							)}
						</div>
						{searching && results.length === 0 && (
							<p className="gbm-block-modal--finder-searching">
								{__(
									'Searching for posts\u2026',
									'block-manager'
								)}
							</p>
						)}
						{!searching && results.length === 0 && (
							<p className="gbm-block-modal--finder-empty">
								{__(
									'No posts found containing this block.',
									'block-manager'
								)}
							</p>
						)}
						{results.length > 0 && (
							<>
								<div className="gbm-block-modal--finder-results">
									{results.map((post) => (
										<ResultItem
											key={post.id}
											post={post}
											postTypeLabel={getPostTypeLabel(
												post.type
											)}
										/>
									))}
								</div>
								{hasMore && (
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
							</>
						)}
					</div>
				</div>
			</div>
		</div>,
		document.body
	);
}
