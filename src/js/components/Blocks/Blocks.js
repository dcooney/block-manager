import { Fragment, useEffect, useRef, useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import axios from 'axios';
import { countDisabledBlocks } from '../../functions/blocks';
import bulkProcess from '../../functions/bulkProcess';
import { exportHook } from '../../functions/export';
import setCategoryStatus from '../../functions/setCategoryStatus';
import Export from '../Global/Export';
import ExportModal from '../Global/ExportModal';
import Loader from '../Global/Loader';
import Notifications from '../Global/Notifications';
import Reset from '../Global/Reset';
import SearchResults from '../Global/SearchResults';
import BlockDetailsModal from '../Global/BlockDetailsModal';
import Category from './components/Category';
import Sidebar from './components/Sidebar';
import Search from '../Global/Search';

/**
 * Render the Blocks component.
 *
 * @param {Object} props              The component props.
 * @param {Array}  props.wpBlocks     Array of WP blocks.
 * @param {Array}  props.wpCategories Array of WP block categories.
 * @return {Element}                  The Blocks component.
 */
export default function Blocks({ wpBlocks, wpCategories }) {
	const resetButtonRef = useRef();
	const exportModalRef = useRef();
	const exportButtonRef = useRef();

	const [search, setSearch] = useState({ term: '', results: 0 });
	const [loading, setLoading] = useState(true);
	const [notifications, setNotifications] = useState([]);
	const [blocks, setBlocks] = useState([]);
	const [infoPanelBlock, setInfoPanelBlock] = useState(null);

	const [disabledBlocks, setDisabled] = useState(
		gbm_localize?.disabledBlocks
	);
	const filteredBlocks = gbm_localize?.filteredBlocks || [];

	// Count the disabled & filtered blocks.
	const { disabledCount, filteredCount } = countDisabledBlocks(
		wpBlocks,
		disabledBlocks,
		filteredBlocks
	);

	/**
	 * Toggle the status of a block.
	 *
	 * @param {Element} element The target element.
	 * @param {string}  block   Block name.
	 * @param {string}  title   Block title.
	 * @return {Promise}        Resolves when the request completes.
	 */
	function toggleBlock(element, block, title) {
		if (!element || element.classList.contains('loading')) {
			return Promise.resolve(false);
		}

		element.classList.add('loading');
		const type = element.classList.contains('disabled')
			? 'enable'
			: 'disable';

		// Send API Request
		return axios({
			method: 'POST',
			url: gbm_localize.root + 'gbm/toggle/',
			headers: {
				'X-WP-Nonce': gbm_localize.nonce,
				'Content-Type': 'application/json',
			},
			data: { block, title, type },
		})
			.then(function (res) {
				const { data = {}, status } = res;
				const { success = true } = data;
				if (data && status === 200) {
					if (success) {
						if (type === 'disable') {
							element.classList.add('disabled');
						} else {
							element.classList.remove('disabled');
						}
						element.classList.remove('loading');
						setCategoryStatus(element);
					}
					setDisabled(data.disabled_blocks);
					setNotifications((prev) => [
						...prev,
						{ id: Date.now(), msg: data?.msg, success },
					]);
				} else {
					element.classList.remove('loading');
					console.warn(__('An error has occurred', 'block-manager'));
				}
			})
			.catch(function (error) {
				element.classList.remove('loading');
				console.warn(error);
			});
	}

	/**
	 * Reset blocks to default state.
	 */
	function resetBlocks() {
		resetButtonRef?.current?.classList.add('spin'); // Loading state.

		axios({
			method: 'POST',
			url: gbm_localize.root + 'gbm/blocks_reset/',
			headers: {
				'X-WP-Nonce': gbm_localize.nonce,
				'Content-Type': 'application/json',
			},
		})
			.then(function (res) {
				const { data = {} } = res;
				const items = document.querySelectorAll(
					'.gbm-block-list .item.disabled:not(.filtered)'
				);
				if (items) {
					items.forEach((item) => {
						item.classList.remove('disabled');
					});
				}
				setDisabled([]);
				setNotifications((prev) => [
					...prev,
					{ id: Date.now(), msg: data?.msg, success: true },
				]);
				setTimeout(function () {
					resetButtonRef?.current?.classList.remove('spin');
				}, 250);
			})
			.catch(function (error) {
				console.warn(error);
				resetButtonRef?.current?.classList.remove('spin');
			});
	}

	/**
	 * Handle search.
	 *
	 * @param {string} term The search term.
	 */
	function searchHandler(term) {
		let count = 0;
		const groups = document.querySelectorAll('.gbm-block-group');
		if (!groups?.length) {
			return;
		}

		if (term !== '') {
			[...groups].forEach(function (group) {
				let total = 0;
				const theBlocks = group.querySelectorAll('.item');
				[...theBlocks].forEach(function (block, index) {
					const str = block.dataset.title.toLowerCase();
					const found = str.includes(term.toLowerCase());

					// Show/hide the block's wrapper (includes the info button).
					const item = block.closest('.gbm-block-item') || block;
					if (found) {
						item.removeAttribute('style');
						total++;
						count++;
					} else {
						item.style.display = 'none';
					}

					// Show/hide entire group if no results.
					if (theBlocks.length === index + 1) {
						if (total === 0) {
							group.style.display = 'none';
						} else {
							group.removeAttribute('style');
						}
					}
				});
			});
			setSearch({ term, results: count });
		} else {
			setSearch({ term: '', results: 0 });
			document.querySelector('#gbm-search').value = '';
			[...groups].forEach(function (group) {
				group.removeAttribute('style');
				const theBlocks = group.querySelectorAll('.item');
				[...theBlocks].forEach(function (block) {
					block.removeAttribute('style');
					block.closest('.gbm-block-item')?.removeAttribute('style');
				});
			});
		}
	}

	/**
	 * Get the visible block before or after the block shown in the details modal.
	 * Uses the rendered list order, so search filtering is respected.
	 *
	 * @param {number} direction -1 for previous, 1 for next.
	 * @return {Object|null}     The adjacent block data, or null.
	 */
	function getAdjacentBlock(direction) {
		if (!infoPanelBlock) {
			return null;
		}
		const rows = [
			...document.querySelectorAll('.gbm-block-group .block-button'),
		].filter((row) => row.offsetParent !== null); // Visible rows only.

		const index = rows.findIndex(
			(row) => row.dataset.id === infoPanelBlock.name
		);
		const adjacent = index !== -1 ? rows[index + direction] : null;
		if (!adjacent) {
			return null;
		}
		return wpBlocks.find((b) => b.name === adjacent.dataset.id) || null;
	}

	const prevBlock = getAdjacentBlock(-1);
	const nextBlock = getAdjacentBlock(1);

	/**
	 * Mutate Blocks on load into categories and display block variations.
	 *
	 * @since 1.0
	 */
	function organizeBlocks() {
		if (!wpBlocks?.length || !wpCategories?.length) {
			return false;
		}

		// Loop block categories to build return data with category as parent.
		const data = wpCategories.map(function (category) {
			return {
				info: category,
				// Group blocks into categories.
				blocks: wpBlocks.filter(function (block) {
					return block.category === category.slug;
				}),
			};
		});

		setBlocks(data); // Set blocks state.
	}

	// On Load
	useEffect(() => {
		organizeBlocks();
	}, []); // eslint-disable-line react-hooks/exhaustive-deps

	return (
		<>
			{loading ? (
				<Loader callback={setLoading} />
			) : (
				<>
					<header className="gbm-block-header">
						<div className="gbm-container">
							<div className="gbm-block-header--title">
								<h2>{__('Blocks', 'block-manager')}</h2>
								<p>
									{__(
										'Remove unwanted blocks from the block inserter.',
										'block-manager'
									)}
								</p>
							</div>
							<div className="gbm-options">
								<div>
									<Reset
										ref={resetButtonRef}
										callback={resetBlocks}
										total={disabledBlocks?.length}
										msg={__(
											'Are you sure you want to reset and activate all currently disabled blocks?',
											'block-manager'
										)}
										title={__(
											'Clear all disabled blocks',
											'block-manager'
										)}
									/>
									<Export
										ref={exportButtonRef}
										callback={() =>
											exportHook(
												exportModalRef?.current,
												'blocks'
											)
										}
										total={disabledBlocks?.length}
										title={__(
											'Export an array of disabled blocks as a WordPress hook',
											'block-manager'
										)}
									/>
								</div>
							</div>
						</div>
					</header>
					<div className="gbm-block-list-wrapper">
						<div className="gbm-container">
							<div className="gbm-sidebar">
								<Sidebar
									blocks={blocks}
									active={
										wpBlocks?.length -
										disabledCount -
										filteredCount
									}
									disabled={disabledCount}
									filtered={filteredCount}
									search={searchHandler}
								/>
								<BlockDetailsModal
									block={infoPanelBlock}
									open={!!infoPanelBlock}
									onClose={() => setInfoPanelBlock(null)}
									isDisabled={
										infoPanelBlock &&
										disabledBlocks?.indexOf(
											infoPanelBlock.name
										) !== -1
									}
									isFiltered={
										infoPanelBlock &&
										filteredBlocks?.indexOf(
											infoPanelBlock.name
										) !== -1
									}
									onToggle={() => {
										// Toggle via the block row so the list and category counts stay in sync.
										const { name, title } = infoPanelBlock;
										const row = document.querySelector(
											`.block-button[data-id="${CSS.escape(
												name
											)}"]`
										);
										return toggleBlock(row, name, title);
									}}
									onPrev={
										prevBlock
											? () => setInfoPanelBlock(prevBlock)
											: null
									}
									onNext={
										nextBlock
											? () => setInfoPanelBlock(nextBlock)
											: null
									}
								/>
							</div>
							<div className="gbm-blocks">
								<Search callback={searchHandler} />
								<SearchResults
									data={search}
									callback={() => searchHandler('')}
									className="blocks-render"
								/>
								{!!blocks?.length &&
									blocks.map((category) => (
										<Fragment key={category.info.slug}>
											{!!category?.blocks?.length && (
												<Category
													data={category}
													toggleBlock={toggleBlock}
													disabledBlocks={
														disabledBlocks
													}
													filteredBlocks={
														filteredBlocks
													}
													callback={(e) =>
														bulkProcess(
															e?.currentTarget,
															'blocks',
															setDisabled,
															setCategoryStatus,
															setNotifications
														)
													}
													onInfoClick={
														setInfoPanelBlock
													}
												/>
											)}
										</Fragment>
									))}
							</div>
						</div>
					</div>

					<ExportModal
						ref={exportModalRef}
						returnButtonRef={exportButtonRef}
						desc={__(
							'Add the the following code to your functions.php to remove blocks at the theme level.',
							'block-manager'
						)}
					/>
					<Notifications
						notifications={notifications}
						setNotifications={setNotifications}
					/>
				</>
			)}
		</>
	);
}
